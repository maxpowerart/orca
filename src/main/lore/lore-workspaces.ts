import { join } from 'node:path'
import type { Repo } from '../../shared/repository/repo-types'
import type { CreateWorktreeProgressEvent } from '../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { FolderWorkspaceCreateRefusedError } from '../project-groups/folder-workspace-create-refusal'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { LoreError, loreBranches, loreInstances } from './lore-cli'
import {
  adoptLoreCopy,
  createLoreCopy,
  discardInterruptedCopies,
  type LoreCopyRequest
} from './lore-copy-create'
import { readRecord } from './lore-copy-records'
import { prepareLoreRemoval, resumeInterruptedRemovals, type LoreRemoval } from './lore-copy-remove'
import { pathExists, resolveCopiesFolder, samePath, toLoreCopyName } from './lore-paths'
import { readLoreSettings } from './lore-settings'
import { LORE_EXISTING_COPY, type LoreProjectBranches } from '../../shared/lore/lore-types'

export type LoreCopyMeta = Pick<WorktreeMeta, 'taskFolderRoot' | 'loreBranch'>

type CreateRequest = {
  name: string
  displayName?: string
  baseBranch?: string
  branchNameOverride?: string
  branchIntent?: string
  creationId?: string
  signal?: AbortSignal
}

const creating = new Map<string, AbortController>()
let sendProgress: (event: CreateWorktreeProgressEvent) => void = () => {}

export function setLoreProgressListener(listener: typeof sendProgress): void {
  sendProgress = listener
}

let rowPaths: (repo: Repo) => string[] = () => []

/** Folders that already have a workspace; one copy never gets two. */
export function setLoreRowPaths(read: typeof rowPaths): void {
  rowPaths = read
}

export function cancelLoreCreate(creationId: string): void {
  creating.get(creationId)?.abort()
}

export async function isLoreProject(repo: Repo): Promise<boolean> {
  return (
    isFolderRepo(repo) &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    (await pathExists(join(repo.path, '.lore', 'config.toml')))
  )
}

let recovery: Promise<string[]> | null = null

/** Once per run: clears what an earlier run left half done. */
export function recoverLoreCopies(): Promise<string[]> {
  recovery ??= (async () => {
    const { executable } = await readLoreSettings()
    await resumeInterruptedRemovals(executable)
    return discardInterruptedCopies(executable)
  })()
  return recovery
}

/** The copy a new workspace of a Lore project lives in; null for every other project. */
export async function maybeCreateLoreCopy(
  repo: Repo,
  request: CreateRequest
): Promise<LoreCopyMeta | null> {
  if (!(await isLoreProject(repo))) {
    return null
  }
  try {
    return await createCopyForRow(repo, request)
  } catch (error) {
    // There is no row, no copy and no agent yet. Only this type tells a launch so, and lets the
    // phone show the reason instead of "outcome unknown".
    throw new FolderWorkspaceCreateRefusedError(
      error instanceof Error ? error.message : String(error),
      { cause: error }
    )
  }
}

async function createCopyForRow(repo: Repo, request: CreateRequest): Promise<LoreCopyMeta> {
  await recoverLoreCopies()
  const settings = await readLoreSettings()
  if (request.baseBranch?.startsWith(LORE_EXISTING_COPY)) {
    const path = request.baseBranch.slice(LORE_EXISTING_COPY.length)
    if (rowPaths(repo).some((listed) => samePath(listed, path))) {
      throw new Error(`${path} already has a workspace.`)
    }
    const record = await adoptLoreCopy(settings, { source: repo.path, path })
    return { taskFolderRoot: record.path, loreBranch: record.branch }
  }
  const existing = request.branchIntent?.startsWith('open-existing')
    ? request.branchNameOverride || request.baseBranch
    : undefined
  const name = toLoreCopyName(
    (existing ? '' : request.branchNameOverride) || request.name || request.displayName || ''
  )
  const controller = new AbortController()
  const signal = request.signal
    ? AbortSignal.any([controller.signal, request.signal])
    : controller.signal
  const { creationId } = request
  if (creationId) {
    creating.set(creationId, controller)
  }
  let shown = -1
  try {
    const copy = {
      source: repo.path,
      branch: existing ? { existing } : { from: request.baseBranch || settings.baseBranch },
      signal,
      onProgress: (percent) => {
        if (percent > shown) {
          shown = percent
          sendProgress({
            creationId,
            phase: 'creating',
            checkout: { percent, completed: percent, total: 100 }
          })
        }
      }
    } satisfies Omit<LoreCopyRequest, 'path' | 'name'>
    const record = await underFreeName(name, request.branchIntent === 'create-exact', (free) =>
      createLoreCopy(settings, { ...copy, path: join(resolveCopiesFolder(repo), free), name: free })
    )
    return { taskFolderRoot: record.path, loreBranch: record.branch }
  } finally {
    if (creationId) {
      creating.delete(creationId)
    }
  }
}

/** A taken name goes on to name-2, as it does for Git. */
async function underFreeName<T>(
  name: string,
  exact: boolean,
  create: (name: string) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await create(attempt === 1 ? name : `${name}-${attempt}`)
    } catch (error) {
      const taken = error instanceof LoreError && ['exists', 'branch_exists'].includes(error.code)
      if (!taken || exact || attempt === 25) {
        throw error
      }
    }
  }
}

/** Null for a row that is not a Lore copy. Throws when the copy must stay. */
export async function maybePrepareLoreRemoval(
  meta: Partial<LoreCopyMeta> | undefined,
  options: { confirmed: boolean }
): Promise<LoreRemoval | null> {
  if (!meta?.taskFolderRoot || !(meta.loreBranch || (await readRecord(meta.taskFolderRoot)))) {
    return null
  }
  return prepareLoreRemoval(meta.taskFolderRoot, options)
}

/** Branches a copy can start on, and copies on this computer that have no row. */
export async function listLoreBranches(
  repo: Repo,
  listedPaths: readonly string[]
): Promise<LoreProjectBranches> {
  const { executable: lore, baseBranch } = await readLoreSettings()
  const options = { noBlock: true }
  const remote = await loreBranches(lore, repo.path, { remote: true, ...options })
  const local = await loreBranches(lore, repo.path, { remote: false, ...options })
  const instances = await loreInstances(lore, repo.path, options)
  const onServer = new Set(remote.map((branch) => branch.id))
  const all = [...remote, ...local.filter((branch) => !onServer.has(branch.id))]
  const unlisted: LoreProjectBranches['unlisted'] = []
  for (const instance of instances) {
    const listed = [repo.path, ...listedPaths].some((path) => samePath(path, instance.path))
    if (!listed && (await pathExists(instance.path))) {
      unlisted.push({
        path: instance.path,
        branch: all.find((branch) => branch.id === instance.branchId)?.name ?? null
      })
    }
  }
  return {
    branches: all
      .map((branch) => ({
        name: branch.name,
        onServer: onServer.has(branch.id),
        usedIn: instances
          .filter((instance) => instance.branchId === branch.id)
          .map((instance) => instance.path)
      }))
      .sort(
        (a, b) =>
          Number(b.name === baseBranch) - Number(a.name === baseBranch) ||
          a.name.localeCompare(b.name)
      ),
    unlisted
  }
}
