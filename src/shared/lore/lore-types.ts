/** Starts every refusal to delete a Lore copy, so the window can offer the right next step. */
export const LORE_KEPT_PREFIX = 'Lore copy kept.'
/** Follows the prefix when only ignored files stand in the way and a second confirmation deletes them. */
export const LORE_CONFIRM_IGNORED = 'Confirm to delete these files too:'

/** Base branch `copy:<folder>` makes the workspace use a copy that already exists. */
export const LORE_EXISTING_COPY = 'copy:'

export type LoreBranchOption = {
  name: string
  onServer: boolean
  /** Folders on this computer that have the branch checked out. */
  usedIn: string[]
}

export type LoreProjectInfo = {
  baseBranch: string
  /** Folder that new copies are made in. */
  copiesFolder: string
}

export type LoreProjectBranches = {
  branches: LoreBranchOption[]
  /** Copies on this computer that have no row yet. */
  unlisted: { path: string; branch: string | null }[]
}

export type LoreIgnoredFolder = { folder: string; count: number; bytes: number }

export type LoreIgnoredSummary = {
  count: number
  bytes: number
  top: LoreIgnoredFolder[]
  digest: string
}

export type LoreRemovalCheck = {
  /** Work that exists nowhere else; any entry blocks deletion. */
  reasons: string[]
  ignored: LoreIgnoredSummary
}

export type LoreApi = {
  /** Null when the folder is not a Lore project on this computer. */
  projectInfo: (args: { repoId: string }) => Promise<LoreProjectInfo | null>
  branches: (args: { repoId: string }) => Promise<LoreProjectBranches>
  cancelCreate: (args: { creationId: string }) => Promise<void>
  checkRemoval: (args: { worktreeId: string }) => Promise<LoreRemovalCheck>
  /** Names of copies that a restart interrupted and that were cleaned up; each is reported once. */
  takeInterrupted: () => Promise<string[]>
}
