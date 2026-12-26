import { useEffect, useState, type ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { removeLoreRowKeepFolder } from '@/lib/lore/keep-lore-folder'
import { appStoreActions } from '@/store/actions'
import { DeleteWorktreeChangesSummary as GitChangesSummary } from '@/components/sidebar/workspace-actions/deletion/DeleteWorktreeChangesSummary'
import type { LoreRemovalCheck } from '../../../../shared/lore/lore-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { toWorktreeRemovalTarget } from '../../../../shared/worktree/removal/removal'

export const loreDeleteDescription = (t: Translate): string =>
  t(
    'lore.remove.description',
    'This is a Lore copy. It is deleted only when everything in it is pushed; its branch is kept.'
  )

/** What stands in the way of deleting one Lore copy, and the way to keep its folder. */
function LoreDeleteReview({ row }: { row: Worktree }): React.JSX.Element {
  const t = useTranslate()
  const [check, setCheck] = useState<LoreRemovalCheck | string | null>(null)
  useEffect(() => {
    let current = true
    window.api.lore?.checkRemoval({ worktreeId: row.id }).then(
      (result) => current && setCheck(result),
      (error: unknown) =>
        current && setCheck(error instanceof Error ? error.message : String(error))
    )
    return () => {
      current = false
    }
  }, [row.id])

  return (
    <div className="space-y-2" data-lore-delete-review="">
      {check === null ? (
        <p className="text-xs text-muted-foreground">
          {t('lore.remove.checking', 'Checking for work that is not pushed…')}
        </p>
      ) : typeof check === 'string' ? (
        <DialogWarning>{check}</DialogWarning>
      ) : (
        <>
          {check.reasons.map((reason) => (
            <DialogWarning key={reason}>{reason}</DialogWarning>
          ))}
          {check.ignored.count > 0 ? (
            <DialogWarning>
              {t(
                'lore.remove.ignored',
                '{{count}} ignored files were made or changed in it. You will be asked again before they are deleted.',
                { count: check.ignored.count }
              )}
            </DialogWarning>
          ) : null}
        </>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          appStoreActions.closeModal()
          void removeLoreRowKeepFolder(toWorktreeRemovalTarget(row))
        }}
      >
        {t('lore.remove.keepFolder', 'Remove from the list, keep the folder')}
      </Button>
    </div>
  )
}

/** Stands in for the Git summary of the delete dialog, and shows it for every other workspace. */
export function DeleteWorktreeChangesSummary(
  props: ComponentProps<typeof GitChangesSummary>
): React.JSX.Element {
  return props.worktree.loreBranch ? (
    <LoreDeleteReview row={props.worktree} />
  ) : (
    <GitChangesSummary {...props} />
  )
}
