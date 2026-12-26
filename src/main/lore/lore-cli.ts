import { spawn, type ChildProcess } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const ZERO = /^0*$/
// Long, because a command may first wait for a clone of another copy to end.
const TIMEOUT_MS = 15 * 60_000
const PATIENCE_MS = 4_000
const LOCK_BUSY = 55

export class LoreError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'LoreError'
  }
}

export const cancelled = (): LoreError => new LoreError('cancelled', 'Cancelled.')

// oxlint-disable-next-line typescript/no-explicit-any -- Lore's JSON events are read field by field and checked where used.
type LoreEvent = { tagName: string; data: any }

type RunOptions = {
  /** Wait a few seconds for another Lore command instead of as long as it runs. */
  noBlock?: boolean
  timeoutMs?: number
  /** Ends Lore at once; pass it only where a half-done step may be thrown away. */
  signal?: AbortSignal
  onEvent?: (event: LoreEvent) => void
}

const running = new Set<ChildProcess>()
process.once('exit', () => {
  for (const child of running) {
    child.kill()
  }
})

export async function runLore(
  lore: string,
  cwd: string,
  args: string[],
  { noBlock = false, ...options }: RunOptions = {}
): Promise<LoreEvent[]> {
  const until = Date.now() + PATIENCE_MS
  for (;;) {
    try {
      return await runOnce(lore, cwd, noBlock ? ['--no-block', ...args] : args, args, options)
    } catch (error) {
      if (!noBlock || !isLoreError(error, 'lore_busy') || Date.now() > until) {
        throw error
      }
      await sleep(200)
    }
  }
}

export function isLoreError(error: unknown, code: string): boolean {
  return error instanceof LoreError && error.code === code
}

function runOnce(
  lore: string,
  cwd: string,
  allArgs: string[],
  args: string[],
  { timeoutMs = TIMEOUT_MS, signal, onEvent }: RunOptions
): Promise<LoreEvent[]> {
  if (signal?.aborted) {
    return Promise.reject(cancelled())
  }
  return new Promise((resolve, reject) => {
    const child = spawn(lore, ['--json', '--non-interactive', ...allArgs], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    running.add(child)
    const events: LoreEvent[] = []
    let rest = ''
    const read = (line: string): void => {
      if (!line.trim()) {
        return
      }
      try {
        const event: LoreEvent = JSON.parse(line)
        events.push(event)
        onEvent?.(event)
      } catch {
        // Some commands also print plain text.
      }
    }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    const abort = (): void => void child.kill()
    signal?.addEventListener('abort', abort, { once: true })
    const settle = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      running.delete(child)
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/)
      rest = lines.pop() ?? ''
      lines.forEach(read)
    })
    child.stderr.resume()
    child.on('error', (error: NodeJS.ErrnoException) => {
      settle()
      reject(
        new LoreError(
          'lore_missing',
          `Cannot start Lore (${lore}: ${error.code}). Put lore on PATH, or set ORCA_LORE_EXECUTABLE.`
        )
      )
    })
    child.on('close', (code) => {
      settle()
      read(rest)
      if (signal?.aborted) {
        return reject(cancelled())
      }
      const verb = args
        .slice(args[0] === '--repository' ? 2 : 0)
        .filter((arg) => !arg.startsWith('-'))
        .slice(0, 3)
        .join(' ')
      if (timedOut) {
        return reject(
          new LoreError('lore_timeout', `lore ${verb} did not finish in ${timeoutMs / 1000} s.`)
        )
      }
      if (code === 0) {
        return resolve(events)
      }
      if (code === LOCK_BUSY) {
        return reject(
          new LoreError('lore_busy', 'Another Lore command is using this copy. Try again later.')
        )
      }
      const detail = events.findLast((event) => event.tagName === 'complete')?.data?.error?.message
      reject(
        new LoreError('lore_failed', `lore ${verb} failed (${code}): ${detail || 'no message'}`)
      )
    })
  })
}

const unknownShape = (command: string): LoreError =>
  new LoreError('lore_output', `lore ${command} answered in a shape Orca does not know.`)

export type LoreStatus = {
  branch: string
  branchId: string
  revision: string
  number: number
  local: string
  localNumber: number
  remote: string
  remoteNumber: number
  localAhead: boolean
  remoteUsable: boolean
  remoteBranchExists: boolean
  staged: boolean
  merging: boolean
  /** Changed or untracked files; null without a scan. */
  changed: number | null
  files: string[]
  added: string[]
  /** Files and whole folders the scan skipped because .loreignore names them. */
  ignored: string[]
}

/** State of a copy. A scan walks the tree and writes to its .lore, so never scan the source. */
export async function loreStatus(
  lore: string,
  path: string,
  { scan, ...options }: { scan: boolean } & Pick<RunOptions, 'signal' | 'noBlock'>
): Promise<LoreStatus> {
  const events = await runLore(lore, path, ['status', scan ? '--scan' : '--revision-only'], options)
  const revision = events.find((event) => event.tagName === 'repositoryStatusRevision')?.data
  if (
    !revision ||
    typeof revision.revisionLocal !== 'string' ||
    !('remoteAvailable' in revision) ||
    (scan && !events.some((event) => event.tagName === 'repositoryStatusSummary'))
  ) {
    throw unknownShape('status')
  }
  const files = events
    .filter((event) => event.tagName === 'repositoryStatusFile')
    .map((event) => event.data)
  return {
    branch: revision.branchName,
    branchId: revision.branch,
    revision: revision.revision,
    number: revision.revisionNumber,
    local: revision.revisionLocal,
    localNumber: revision.revisionLocalNumber,
    remote: revision.revisionRemote,
    remoteNumber: revision.revisionRemoteNumber,
    localAhead: revision.isLocalAhead !== 0,
    remoteUsable: revision.remoteAvailable === 1 && revision.remoteAuthorized === 1,
    remoteBranchExists: revision.remoteBranchExist === 1,
    // Not revisionStaged: a scan sets it too, and it stays set after the change is gone.
    staged: files.some((file) => file.flagStaged),
    merging: await mergePending(lore, path, revision, options),
    // Folders are listed besides their files; count each change once.
    changed: scan ? files.filter((file) => file.type !== 'directory').length || files.length : null,
    files: files.map((file) => file.path),
    added: files.filter((file) => file.action === 'add').map((file) => file.path),
    ignored: events
      .filter((event) => event.tagName === 'filterExclude')
      .map((event) => event.data.path)
  }
}

/**
 * Lore keeps naming the merged revision after the merge is committed, and a clone inherits that.
 * The merge is over once the current revision has it as a parent.
 */
async function mergePending(
  lore: string,
  path: string,
  { revision, revisionMerged }: { revision: string; revisionMerged?: string },
  options: Pick<RunOptions, 'signal' | 'noBlock'>
): Promise<boolean> {
  if (ZERO.test(revisionMerged ?? 'x')) {
    return false
  }
  const events = await runLore(lore, path, ['revision', 'info', revision], options)
  const parents = events.find((event) => event.tagName === 'revisionInfo')?.data.parent
  return !(Array.isArray(parents) && parents.includes(revisionMerged))
}

export type LoreBranch = {
  id: string
  name: string
  latest: string
  stack: { branch: string; revision: string }[]
}

export async function loreBranches(
  lore: string,
  path: string,
  { remote, ...options }: { remote: boolean } & Pick<RunOptions, 'signal' | 'noBlock'>
): Promise<LoreBranch[]> {
  const events = await runLore(
    lore,
    path,
    ['branch', 'list', ...(remote ? ['--remote'] : [])],
    options
  )
  if (!events.some((event) => event.tagName === 'branchListEnd')) {
    throw unknownShape('branch list')
  }
  return events
    .filter((event) => event.tagName === 'branchListEntry')
    .map(({ data }) => ({
      id: data.id,
      name: data.name,
      latest: data.latest,
      stack: data.stack ?? []
    }))
}

/** The server's latest revision. The remote branch list lags behind a push for a moment. */
export async function loreServerLatest(
  lore: string,
  path: string,
  branch: LoreBranch
): Promise<string> {
  const events = await runLore(lore, path, ['branch', 'info', branch.name, '--remote'])
  const info = events.find((event) => event.tagName === 'branchInfo')?.data
  if (
    info?.id !== branch.id ||
    typeof info.latestRemote !== 'string' ||
    ZERO.test(info.latestRemote)
  ) {
    throw new LoreError(
      'lore_output',
      `The server did not name the latest revision of ${branch.name}.`
    )
  }
  return info.latestRemote
}

/** Every copy of the repository on this computer. */
export async function loreInstances(
  lore: string,
  path: string,
  options: Pick<RunOptions, 'signal' | 'noBlock'> = {}
): Promise<{ id: string; path: string; branchId: string }[]> {
  const events = await runLore(lore, path, ['repository', 'instance', 'list'], options)
  return events
    .filter((event) => event.tagName === 'repositoryInstance' && event.data.stale === 0)
    .map(({ data }) => ({
      id: Buffer.from(data.instanceId.data).toString('hex'),
      path: data.path,
      branchId: data.branch
    }))
}

/** Files and folders in the current revision; only used to show how far a clone is. */
export async function loreEntryCount(
  lore: string,
  path: string,
  signal?: AbortSignal
): Promise<number | null> {
  const events = await runLore(lore, path, ['status', '--count'], { signal })
  const count = events.find((event) => event.tagName === 'repositoryStatusCount')?.data
  return count ? count.files + count.directories : null
}
