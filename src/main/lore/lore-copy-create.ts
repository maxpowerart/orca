import { mkdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  LoreError,
  cancelled,
  loreBranches,
  loreEntryCount,
  loreInstances,
  loreServerLatest,
  loreStatus,
  runLore,
  type LoreBranch
} from './lore-cli'
import {
  claimRecord,
  deleteRecord,
  ignoredListFile,
  listRecords,
  readRecord,
  thisProcess,
  updateRecord,
  type LoreCopyRecord
} from './lore-copy-records'
import { pruneIgnored, writeIgnoredList } from './lore-ignored-files'
import {
  LONG_MS,
  deleteFolder,
  deleteInstance,
  instanceId,
  unfinishedClones
} from './lore-instance'
import { assertApart, assertPlainDirectory, pathExists } from './lore-paths'
import type { LoreSettings } from './lore-settings'

export type LoreCopyRequest = {
  source: string
  path: string
  name: string
  /** A new branch from `from`, or work on the existing `branch`. */
  branch: { from: string } | { existing: string }
  signal: AbortSignal
  /** Share of the copy that is on disk, 0 to 100. */
  onProgress: (percent: number) => void
}

type Plan = {
  branch: string
  isNew: boolean
  start: LoreBranch
  onServer: boolean
  known: Record<string, string>
}

/**
 * Makes a copy of the source on the latest server revision of a branch. The source is only read:
 * its branch, local changes and unpushed revisions neither matter nor come along.
 */
export async function createLoreCopy(
  settings: LoreSettings,
  request: LoreCopyRequest
): Promise<LoreCopyRecord> {
  const { source, path, name } = request
  assertApart(path, source)
  await assertPlainDirectory(source)
  await mkdir(dirname(path), { recursive: true })
  await assertPlainDirectory(dirname(path))
  if (await pathExists(path)) {
    throw new LoreError('exists', `${path} already exists. Choose another name.`)
  }
  const record: LoreCopyRecord = {
    path,
    source,
    name,
    branch: 'existing' in request.branch ? request.branch.existing : name,
    state: 'creating',
    owner: thisProcess,
    leftovers: await unfinishedClones(path),
    base: null,
    fromId: null,
    known: {}
  }
  await claimRecord(record)
  try {
    const plan = await choosePlan(settings.executable, request)
    await makeCopy(settings, request, record, plan)
    return record
  } catch (error) {
    await discardCopy(settings.executable, record).catch((cleanup: unknown) => {
      console.warn(`[lore] could not clear the unfinished copy ${path}:`, cleanup)
    })
    throw error
  }
}

async function choosePlan(
  lore: string,
  { source, name, branch, signal }: LoreCopyRequest
): Promise<Plan> {
  const status = await loreStatus(lore, source, { scan: false, signal })
  if (!status.remoteUsable) {
    throw new LoreError(
      'server_unreachable',
      'The Lore server did not answer; a copy needs the latest revision.'
    )
  }
  const [local, remote] = await Promise.all([
    loreBranches(lore, source, { remote: false, signal }),
    loreBranches(lore, source, { remote: true, signal })
  ])
  const known = Object.fromEntries(local.map((entry) => [entry.id, entry.latest]))
  if ('from' in branch) {
    const taken = [...remote, ...local].find(
      (entry) => entry.name.toLowerCase() === name.toLowerCase()
    )
    if (taken) {
      throw new LoreError(
        'branch_exists',
        `Lore branch ${taken.name} already exists. Work on it, or choose another name.`
      )
    }
    const start = remote.find((entry) => entry.name === branch.from)
    if (!start) {
      throw new LoreError('unknown_branch', `The Lore server has no branch ${branch.from}.`)
    }
    return { branch: name, isNew: true, start, onServer: true, known }
  }
  const onServer = remote.find((entry) => entry.name === branch.existing)
  const start = onServer ?? local.find((entry) => entry.name === branch.existing)
  if (!start) {
    throw new LoreError('unknown_branch', `There is no Lore branch ${branch.existing}.`)
  }
  if (onServer && status.branchId === start.id && status.localAhead) {
    throw branchAhead(start.name)
  }
  return { branch: start.name, isNew: false, start, onServer: Boolean(onServer), known }
}

// Copies share one store and with it the local end of each branch, so work directly on such a
// branch would build on revisions the server does not have.
const branchAhead = (name: string): LoreError =>
  new LoreError(
    'branch_ahead',
    `This computer has revisions of ${name} that are not pushed, and a copy on ${name} would carry them. Push them first, or make a new branch from ${name}.`
  )

async function makeCopy(
  settings: LoreSettings,
  { source, path, signal, onProgress }: LoreCopyRequest,
  record: LoreCopyRecord,
  plan: Plan
): Promise<void> {
  const lore = settings.executable
  const check = (): void => {
    if (signal.aborted) {
      throw cancelled()
    }
  }
  const total = await loreEntryCount(lore, source, signal).catch(() => null)
  check()
  onProgress(0)
  await runLore(lore, source, ['repository', 'instance', 'clone', path], {
    timeoutMs: LONG_MS,
    signal,
    onEvent: ({ tagName, data }) => {
      if (tagName === 'repositoryInstanceCloneProgress' && total) {
        onProgress(Math.min(95, Math.floor((data.clonedEntryCount / total) * 95)))
      }
    }
  })
  onProgress(96)
  let target = plan.start.latest
  let switchTo = [plan.start.name, '--local']
  if (plan.onServer) {
    // Asked again: the clone took a while. The exact revision, because the name alone could lead to
    // revisions that exist only on this computer.
    target = await loreServerLatest(lore, path, plan.start)
    switchTo = [plan.start.name, target]
  }
  check()
  // Not cancelled half way: it writes to the store all copies share.
  await runLore(lore, path, ['branch', 'switch', ...switchTo, '--reset'], { timeoutMs: LONG_MS })
  check()
  const carried = await loreStatus(lore, path, { scan: true, signal })
  for (const file of carried.added) {
    await deleteAdded(path, file)
  }
  await pruneIgnored(path, carried.ignored, settings.keepSaved)
  check()
  onProgress(98)
  const ready = await loreStatus(lore, path, { scan: true, signal })
  if (plan.onServer && !plan.isNew && ready.localAhead) {
    throw branchAhead(plan.start.name)
  }
  const clean = !ready.changed && !ready.staged && !ready.merging && ready.remoteUsable
  if (ready.branchId !== plan.start.id || ready.revision !== target || !clean) {
    throw new LoreError(
      'not_at_start',
      `The copy did not end up clean on ${plan.start.name}. ${ready.files.slice(0, 5).join(', ')}`
    )
  }
  let { branchId } = ready
  if (plan.isNew) {
    await runLore(lore, path, ['branch', 'create', plan.branch])
    const after = await loreStatus(lore, path, { scan: false })
    if (after.branch !== plan.branch || after.revision !== target) {
      throw new LoreError('bad_copy', 'The copy is not on the new branch.')
    }
    branchId = after.branchId
  }
  const instance = await instanceId(path)
  if (!instance || instance === (await instanceId(source))) {
    throw new LoreError('bad_copy', 'The copy is not an instance of its own.')
  }
  await writeIgnoredList(ignoredListFile(path), path, ready.ignored)
  check()
  // What of this branch is on the server for certain: all, or up to where it left its parent.
  const parent = plan.start.stack[0]
  const base = plan.onServer
    ? { base: target, fromId: plan.start.id }
    : { base: parent?.revision ?? null, fromId: parent?.branch ?? null }
  await updateRecord(record, {
    state: 'ready',
    ...base,
    branch: plan.branch,
    branchId,
    instance,
    known: plan.known,
    leftovers: undefined
  })
}

async function deleteAdded(path: string, file: string): Promise<void> {
  const full = join(path, file)
  if (await pathExists(full)) {
    await assertPlainDirectory(dirname(full))
    await rm(full, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** Deletes a copy that never became ready: it did not exist when this record claimed the folder. */
export async function discardCopy(lore: string, record: LoreCopyRecord): Promise<void> {
  if (record.state !== 'creating') {
    throw new LoreError('finished', `${record.path} is a finished copy.`)
  }
  assertApart(record.path, record.source)
  const parent = dirname(record.path)
  if (await pathExists(parent)) {
    await assertPlainDirectory(parent)
    const mine = (await unfinishedClones(record.path)).filter(
      (entry) => !record.leftovers?.includes(entry)
    )
    // The lock first: while a Lore clone still runs, Windows refuses to delete it.
    for (const entry of mine.filter((name) => name.endsWith('.lock'))) {
      await rm(join(parent, entry), { force: true, maxRetries: 5, retryDelay: 200 })
    }
    for (const entry of mine.filter((name) => !name.endsWith('.lock'))) {
      await deleteFolder(join(parent, entry))
    }
    if (await pathExists(record.path)) {
      // Someone may have made this folder in the same moment; only a clone has .lore.
      if (!(await pathExists(join(record.path, '.lore')))) {
        throw new LoreError('not_a_copy', `${record.path} is not a Lore copy; it is left alone.`)
      }
      await deleteInstance(lore, record.path, record.source)
    }
  }
  await deleteRecord(record.path)
}

/** Clears copies whose create ended with an earlier run of Orca. Returns their names. */
export async function discardInterruptedCopies(lore: string): Promise<string[]> {
  const names: string[] = []
  for (const record of await listRecords()) {
    if (record.state !== 'creating' || record.owner === thisProcess) {
      continue
    }
    try {
      await discardCopy(lore, record)
      names.push(record.name)
    } catch (error) {
      console.warn(`[lore] could not clear the interrupted copy ${record.path}:`, error)
    }
  }
  return names
}

/** Takes a copy without a row under Orca's care, where it is and as it is. */
export async function adoptLoreCopy(
  settings: LoreSettings,
  { source, path }: { source: string; path: string }
): Promise<LoreCopyRecord> {
  const lore = settings.executable
  assertApart(path, source)
  await assertPlainDirectory(path)
  const instance = await instanceId(path)
  const known = await loreInstances(lore, source, { noBlock: true })
  if (!instance || !known.some((entry) => entry.id === instance)) {
    throw new LoreError('not_a_copy', `${path} is not a copy of this Lore project.`)
  }
  const own = await readRecord(path)
  if (own?.state === 'ready' && own.instance === instance) {
    return own
  }
  const status = await loreStatus(lore, path, { scan: false, noBlock: true })
  const record: LoreCopyRecord = {
    path,
    source,
    name: basename(path),
    branch: status.branch,
    state: 'ready',
    owner: thisProcess,
    instance,
    // Unknown, so removal trusts nothing but the server.
    base: null,
    fromId: null,
    branchId: status.branchId,
    known: {}
  }
  await claimRecord(record)
  return record
}
