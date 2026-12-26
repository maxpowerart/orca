import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import type { WorktreeRemovalTarget } from '../../../../shared/worktree/removal/removal'

/** Takes the workspace off the list; its folder and everything in it stay. */
export async function removeLoreRowKeepFolder(target: WorktreeRemovalTarget): Promise<void> {
  const row = { id: target.id, hostId: target.executionHostId ?? undefined }
  const removal = useAppStore.getState().removeWorktree(target, false, {
    mode: 'forget-local',
    confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, [row])
  })
  leaveActiveWorktreeBeingDeleted([row])
  const result = await removal
  if (!result.ok) {
    toast.error(result.error)
  }
}
