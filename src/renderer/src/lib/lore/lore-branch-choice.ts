import { basename } from '@/lib/path'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { LORE_EXISTING_COPY } from '../../../../shared/lore/lore-types'

/** In mode `copy` the branch field holds the folder of a copy that already exists. */
export type LoreBranchChoice = { mode: 'new' | 'existing' | 'copy'; branch: string }

let choice: (LoreBranchChoice & { repoId: string }) | null = null

/** The open create dialog's branch; null when its project is not a Lore project. */
export function setLoreBranchChoice(next: typeof choice): void {
  choice = next
}

/** Last in the create request, so the chosen Lore branch wins over what the name implied. */
export function loreBranchFields({
  repoId,
  nameWasGenerated
}: {
  repoId: string
  nameWasGenerated?: boolean
}): Partial<
  Pick<
    WorktreeCreationRequest,
    'baseBranch' | 'branchNameOverride' | 'branchIntent' | 'name' | 'nameWasGenerated'
  >
> {
  if (choice?.repoId !== repoId || !choice.branch) {
    return {}
  }
  const { mode, branch } = choice
  if (mode === 'existing') {
    return { branchNameOverride: branch, branchIntent: 'open-existing-v2' }
  }
  return {
    baseBranch: mode === 'copy' ? `${LORE_EXISTING_COPY}${branch}` : branch,
    branchNameOverride: undefined,
    branchIntent: 'create-new',
    ...(mode === 'copy' && nameWasGenerated
      ? { name: basename(branch), nameWasGenerated: false }
      : {})
  }
}
