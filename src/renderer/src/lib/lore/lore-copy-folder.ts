import type { AppState } from '@/store/types'

/** Folder of a Lore copy, so its terminal tabs are named after it and not after the project. */
export function loreCopyFolder(
  { worktreesByRepo }: Pick<AppState, 'worktreesByRepo'>,
  worktreeId: string
): string | undefined {
  for (const rows of Object.values(worktreesByRepo)) {
    const row = rows.find(({ id }) => id === worktreeId)
    if (row) {
      return row.loreBranch ? row.path : undefined
    }
  }
  return undefined
}
