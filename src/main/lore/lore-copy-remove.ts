import { randomUUID } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  LORE_CONFIRM_IGNORED,
  LORE_KEPT_PREFIX,
  type LoreIgnoredSummary,
  type LoreRemovalCheck
} from '../../shared/lore/lore-types'
import { LoreError } from './lore-cli'
import {
  deleteRecord,
  ignoredListFile,
  listRecords,
  readRecord,
  updateRecord,
  type LoreCopyRecord
} from './lore-copy-records'
import { reasonsToKeep } from './lore-copy-safety'
import { changedIgnored, describeIgnored } from './lore-ignored-files'
import { deleteInstance, instanceId } from './lore-instance'
import { assertApart, assertPlainDirectory, pathExists, samePath } from './lore-paths'
import { readLoreSettings } from './lore-settings'

const CONFIRM_MS = 10 * 60_000
/** The list of ignored files each refusal has shown; confirming deletes exactly that list. */
const shown = new Map<string, { digest: string; at: number }>()

export type LoreRemoval = {
  /** Call after everything that works in the copy has been stopped. */
  delete: (watchers: WatcherGate) => Promise<void>
}

type WatcherGate = {
  /** Closes Orca's own file watchers on a folder, which would keep Windows from moving it. */
  acquireFileWatcherRemoval: (
    path: string
  ) => Promise<{ finish: (removed: boolean) => Promise<unknown> }>
}

const kept = (text: string): LoreError => new LoreError('kept', `${LORE_KEPT_PREFIX} ${text}`)

export async function checkLoreRemoval(path: string): Promise<LoreRemovalCheck> {
  const { executable } = await readLoreSettings()
  const record = await requireOwnCopy(path)
  const { status, reasons } = await reasonsToKeep(executable, path, record)
  return {
    reasons,
    ignored: await changedIgnored(ignoredListFile(path), path, status.ignored)
  }
}

/**
 * Refuses unless everything in the copy is committed and pushed. Ignored files made or changed in
 * it need `confirmed` after a refusal that listed them; nothing else can be waived.
 */
export async function prepareLoreRemoval(
  path: string,
  { confirmed }: { confirmed: boolean }
): Promise<LoreRemoval> {
  if (!(await pathExists(path))) {
    return { delete: () => finishMissing(path) }
  }
  const { reasons, ignored } = await checkLoreRemoval(path)
  if (reasons.length > 0) {
    throw kept(reasons.join(' '))
  }
  const seen = shown.get(path)
  const agreed = confirmed && seen?.digest === ignored.digest && Date.now() - seen.at < CONFIRM_MS
  if (ignored.count > 0 && !agreed) {
    throw ignoredRefusal(path, ignored)
  }
  return {
    delete: async (watchers) => {
      const gate = await watchers.acquireFileWatcherRemoval(path)
      let removed = false
      try {
        await deleteChecked(path, ignored.digest)
        removed = true
      } finally {
        await gate.finish(removed)
      }
    }
  }
}

function ignoredRefusal(path: string, ignored: LoreIgnoredSummary): LoreError {
  shown.set(path, { digest: ignored.digest, at: Date.now() })
  return kept(`${LORE_CONFIRM_IGNORED} ${describeIgnored(ignored)}`)
}

async function requireOwnCopy(path: string): Promise<LoreCopyRecord> {
  const record = await readRecord(path)
  if (!record || record.state === 'creating' || !samePath(record.path, path)) {
    throw kept(`Orca has no record of ${path}, so it will not delete it.`)
  }
  assertApart(path, record.source)
  await assertPlainDirectory(path)
  const instance = await instanceId(path)
  if (!instance || instance !== record.instance || instance === (await instanceId(record.source))) {
    throw kept(`${path} is not the copy Orca knows; it is left alone.`)
  }
  return record
}

async function deleteChecked(path: string, digest: string): Promise<void> {
  const { executable } = await readLoreSettings()
  const record = await requireOwnCopy(path)
  // A sibling, so the move is a rename on the same volume.
  const trash = join(dirname(path), `.${basename(path)}.removing-${randomUUID().slice(0, 8)}`)
  await updateRecord(record, { state: 'removing', trash, verified: false })
  try {
    // Windows refuses to rename a folder some program still has open, so this also proves nobody is
    // writing; the second check then covers what changed since the first.
    await moveAside(path, trash)
    try {
      const { status, reasons } = await reasonsToKeep(executable, trash, record)
      const now = await changedIgnored(ignoredListFile(path), trash, status.ignored)
      if (reasons.length > 0) {
        throw kept(reasons.join(' '))
      }
      if (now.digest !== digest) {
        throw ignoredRefusal(path, now)
      }
    } catch (error) {
      await rename(trash, path)
      throw error
    }
  } catch (error) {
    if (await pathExists(path)) {
      await updateRecord(record, { state: 'ready', trash: undefined, verified: undefined })
    }
    throw error
  }
  await updateRecord(record, { verified: true })
  await deleteTrash(executable, record)
}

async function moveAside(path: string, trash: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(path, trash)
      return
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
        throw error
      }
      if (attempt === 20) {
        throw kept(`A program still uses ${path}. Close it and try again.`)
      }
      await sleep(500)
    }
  }
}

async function deleteTrash(lore: string, record: LoreCopyRecord): Promise<void> {
  const { trash } = record
  if (!trash || !samePath(dirname(trash), dirname(record.path))) {
    throw new LoreError('outside', `${trash} is not beside ${record.path}; it is left alone.`)
  }
  if (await pathExists(trash)) {
    await deleteInstance(lore, trash, record.source)
  }
  await deleteRecord(record.path)
}

async function finishMissing(path: string): Promise<void> {
  const record = await readRecord(path)
  await (record?.state === 'removing'
    ? resumeRemoval((await readLoreSettings()).executable, record)
    : deleteRecord(path))
}

/** Finishes a removal that was stopped half way, or undoes it when nothing was deleted yet. */
async function resumeRemoval(lore: string, record: LoreCopyRecord): Promise<void> {
  if (record.verified) {
    await deleteTrash(lore, record)
    return
  }
  if (record.trash && (await pathExists(record.trash)) && !(await pathExists(record.path))) {
    await assertPlainDirectory(record.trash)
    await rename(record.trash, record.path)
  }
  await updateRecord(record, { state: 'ready', trash: undefined, verified: undefined })
}

/** At start: no removal of an earlier run may stay half done. */
export async function resumeInterruptedRemovals(lore: string): Promise<void> {
  for (const record of await listRecords()) {
    if (record.state === 'removing') {
      await resumeRemoval(lore, record).catch((error: unknown) => {
        console.warn(`[lore] could not finish removing ${record.path}:`, error)
      })
    }
  }
}
