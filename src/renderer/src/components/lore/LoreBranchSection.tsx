import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { setLoreBranchChoice, type LoreBranchChoice } from '@/lib/lore/lore-branch-choice'
import { basename } from '@/lib/path'
import { appStoreActions } from '@/store/actions'
import type {
  LoreApi,
  LoreProjectBranches,
  LoreProjectInfo
} from '../../../../shared/lore/lore-types'

/** Branch, folder and existing copies, shown in the create dialog for Lore projects only. */
export function LoreBranchSection({ repoId }: { repoId: string }): React.JSX.Element | null {
  const { lore } = window.api
  const [info, setInfo] = useState<{ repoId: string; project: LoreProjectInfo } | null>(null)

  useEffect(() => {
    let current = true
    setLoreBranchChoice(null)
    void lore
      ?.projectInfo({ repoId })
      .catch(() => null)
      .then((project) => current && setInfo(project && { repoId, project }))
    return () => {
      current = false
    }
  }, [lore, repoId])

  return lore && info?.repoId === repoId ? (
    <LoreBranchFields key={repoId} lore={lore} repoId={repoId} project={info.project} />
  ) : null
}

function LoreBranchFields({
  lore,
  repoId,
  project
}: {
  lore: LoreApi
  repoId: string
  project: LoreProjectInfo
}): React.JSX.Element {
  const t = useTranslate()
  const [choice, setChoice] = useState<LoreBranchChoice>({
    mode: 'new',
    branch: project.baseBranch
  })
  const [found, setFound] = useState<LoreProjectBranches | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setLoreBranchChoice({ repoId, ...choice }), [repoId, choice])
  useEffect(() => {
    let current = true
    lore.branches({ repoId }).then(
      (branches) => current && setFound(branches),
      (cause: unknown) =>
        current && setError(cause instanceof Error ? cause.message : String(cause))
    )
    return () => {
      current = false
    }
  }, [lore, repoId])

  // A new branch starts from the server's newest revision, so only server branches qualify.
  const copies = found?.unlisted ?? []
  const names =
    choice.mode === 'copy'
      ? copies.map(({ path }) => path)
      : (found?.branches ?? [])
          .filter((branch) => choice.mode === 'existing' || branch.onServer)
          .map((branch) => branch.name)
  const options = names.includes(choice.branch) ? names : [choice.branch, ...names]
  const optionLabel = (name: string): string => {
    const branch = choice.mode === 'copy' && copies.find(({ path }) => path === name)?.branch
    return choice.mode === 'copy' ? `${basename(name)}${branch ? ` (${branch})` : ''}` : name
  }
  const usedIn =
    choice.mode === 'existing'
      ? (found?.branches.find((branch) => branch.name === choice.branch)?.usedIn ?? [])
      : []

  return (
    <div className="space-y-2" data-lore-branch-section="">
      <span className="text-xs font-medium text-muted-foreground">
        {t('lore.create.branch', 'Lore branch')}
      </span>
      <div className="flex min-w-0 gap-2">
        <Select
          value={choice.mode}
          onValueChange={(mode) =>
            setChoice(({ mode: before, branch }) =>
              mode === 'copy'
                ? { mode, branch: copies[0]?.path ?? '' }
                : {
                    mode: mode === 'existing' ? 'existing' : 'new',
                    branch: before === 'copy' ? project.baseBranch : branch
                  }
            )
          }
        >
          <SelectTrigger
            className="w-44 shrink-0"
            aria-label={t('lore.create.mode', 'Branch mode')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="new">{t('lore.create.newFrom', 'New branch from')}</SelectItem>
            <SelectItem value="existing">{t('lore.create.workOn', 'Work on')}</SelectItem>
            {copies.length > 0 ? (
              <SelectItem value="copy">{t('lore.create.useCopy', 'Use existing copy')}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>
        <Select
          value={choice.branch}
          onValueChange={(branch) => setChoice((previous) => ({ ...previous, branch }))}
        >
          <SelectTrigger
            className="min-w-0 flex-1"
            aria-label={t('lore.create.branch', 'Lore branch')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((name) => (
              <SelectItem key={name} value={name}>
                {optionLabel(name)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {found || error ? null : (
        <p className="text-xs text-muted-foreground">
          {t('lore.create.reading', 'Reading branches and copies…')}
        </p>
      )}
      {usedIn.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('lore.create.usedIn', 'Also checked out in {{paths}}', { paths: usedIn.join(', ') })}
        </p>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {choice.mode === 'copy' ? (
        <p className="break-all text-xs text-muted-foreground">{choice.branch}</p>
      ) : (
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span>{t('lore.create.folder', 'Copies are made in')}</span>
          <Input
            density="compact"
            variant="code"
            spellCheck={false}
            defaultValue={project.copiesFolder}
            onBlur={(event) => {
              const folder = event.currentTarget.value.trim()
              if (folder !== project.copiesFolder) {
                void appStoreActions.updateRepo(repoId, { worktreeBasePath: folder || undefined })
              }
            }}
          />
        </label>
      )}
    </div>
  )
}
