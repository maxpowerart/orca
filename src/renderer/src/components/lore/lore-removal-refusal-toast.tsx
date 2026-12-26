import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { removeLoreRowKeepFolder } from '@/lib/lore/keep-lore-folder'
import { LORE_CONFIRM_IGNORED, LORE_KEPT_PREFIX } from '../../../../shared/lore/lore-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

type LoreRemovalRefusal = {
  error: string
  worktreeName: string
  worktreeId: string
  executionHostId?: ExecutionHostId | null
  /** Deletes the copy together with the ignored files the refusal listed. */
  onForceDelete: () => void
}

/** True when the refusal came from the Lore check and this toast explains it. */
export function showLoreRemovalRefusal(refusal: LoreRemovalRefusal): boolean {
  const at = refusal.error.indexOf(LORE_KEPT_PREFIX)
  if (at === -1) {
    return false
  }
  const reason = refusal.error.slice(at + LORE_KEPT_PREFIX.length).trim()
  const id = `lore-removal:${refusal.worktreeId}`
  toast.error(
    translate('lore.remove.kept', '{{name}} was not deleted', { name: refusal.worktreeName }),
    {
      id,
      duration: Infinity,
      dismissible: true,
      description: (
        <LoreRefusalBody {...refusal} reason={reason} dismiss={() => toast.dismiss(id)} />
      )
    }
  )
  return true
}

function LoreRefusalBody({
  reason,
  worktreeId,
  executionHostId = null,
  onForceDelete,
  dismiss
}: LoreRemovalRefusal & { reason: string; dismiss: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex w-full flex-col gap-3">
      <p className="wrap-anywhere text-sm leading-5 text-popover-foreground/80">{reason}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            dismiss()
            void removeLoreRowKeepFolder({ id: worktreeId, executionHostId })
          }}
        >
          {t('lore.remove.keepFolder', 'Remove from the list, keep the folder')}
        </Button>
        {reason.startsWith(LORE_CONFIRM_IGNORED) ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              dismiss()
              onForceDelete()
            }}
          >
            {t('lore.remove.withIgnored', 'Delete with these files')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
