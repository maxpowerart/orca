import type { Repo } from '../../shared/repository/repo-types'
import type { LoreApi, LoreProjectInfo } from '../../shared/lore/lore-types'
import { broadcastToFullWindowsOrFallback } from '../host/full-window-broadcast-port'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { isFolderWorkspaceIdForRepo } from '../ipc/worktrees/folder-workspace-model'
import { notifyWorktreesChanged } from '../ipc/worktrees/worktree-change-notifications'
import type { WorktreeIpcContext } from '../ipc/worktrees/worktree-ipc-context'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { loreStatus } from './lore-cli'
import { checkLoreRemoval } from './lore-copy-remove'
import { pathExists, resolveCopiesFolder } from './lore-paths'
import { readLoreSettings } from './lore-settings'
import {
  cancelLoreCreate,
  isLoreProject,
  listLoreBranches,
  recoverLoreCopies,
  setLoreProgressListener,
  setLoreRowPaths
} from './lore-workspaces'

type Args<K extends keyof LoreApi> = Parameters<LoreApi[K]>[0]

export function registerLoreHandlers(context: WorktreeIpcContext, ipc: IpcHandleRegistrar): void {
  const { store, mainWindow, runtime } = context
  setLoreProgressListener((progress) =>
    broadcastToFullWindowsOrFallback(mainWindow, 'createWorktree:progress', progress)
  )

  const loreRepo = async (repoId: string): Promise<Repo> => {
    const repo = store.getRepo(repoId)
    if (!repo || !(await isLoreProject(repo))) {
      throw new Error('This project is not a Lore project on this computer.')
    }
    return repo
  }
  const copyRows = (repo: Repo): { id: string; path: string; branch?: string }[] =>
    Object.entries(store.getAllWorktreeMeta()).flatMap(([id, meta]) =>
      meta.taskFolderRoot && isFolderWorkspaceIdForRepo(repo, id)
        ? [{ id, path: meta.taskFolderRoot, branch: meta.loreBranch }]
        : []
    )

  setLoreRowPaths((repo) => copyRows(repo).map((row) => row.path))

  /** The branch may be switched inside a copy; the row follows. */
  const refreshBranches = async (repo: Repo): Promise<void> => {
    const { executable } = await readLoreSettings()
    let changed = false
    for (const row of copyRows(repo)) {
      if (!row.branch || !(await pathExists(row.path))) {
        continue
      }
      const status = await loreStatus(executable, row.path, { scan: false, noBlock: true }).catch(
        () => null
      )
      if (status?.branch && status.branch !== row.branch) {
        store.setWorktreeMeta(hostWorktreeTargetForRepo(row.id, repo), {
          loreBranch: status.branch
        })
        changed = true
      }
    }
    if (changed) {
      runtime.invalidateResolvedWorktreeCache()
      notifyWorktreesChanged(mainWindow, repo.id)
    }
  }

  ipc.handle(
    'lore:projectInfo',
    async (_event, { repoId }: Args<'projectInfo'>): Promise<LoreProjectInfo | null> => {
      const repo = store.getRepo(repoId)
      if (!repo || !(await isLoreProject(repo))) {
        return null
      }
      void refreshBranches(repo).catch((error: unknown) =>
        console.warn('[lore] could not refresh branches:', error)
      )
      return {
        baseBranch: (await readLoreSettings()).baseBranch,
        copiesFolder: resolveCopiesFolder(repo)
      }
    }
  )

  ipc.handle('lore:branches', async (_event, { repoId }: Args<'branches'>) => {
    const repo = await loreRepo(repoId)
    return listLoreBranches(
      repo,
      copyRows(repo).map((row) => row.path)
    )
  })

  ipc.handle('lore:cancelCreate', (_event, { creationId }: Args<'cancelCreate'>) =>
    cancelLoreCreate(creationId)
  )

  ipc.handle('lore:checkRemoval', (_event, { worktreeId }: Args<'checkRemoval'>) => {
    const path = store.getWorktreeMeta(worktreeId)?.taskFolderRoot
    if (!path) {
      throw new Error('This workspace has no Lore copy.')
    }
    return checkLoreRemoval(path)
  })

  let reported = false
  ipc.handle('lore:takeInterrupted', async () => {
    const names = await recoverLoreCopies()
    const first = !reported
    reported = true
    return first ? names : []
  })
}
