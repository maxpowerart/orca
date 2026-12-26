/** Second line of a Lore copy's row: its branch, where other folder workspaces show the folder. */
export function LoreBranchLabel({ branch }: { branch: string }): React.JSX.Element {
  return (
    <span
      className="-my-0.5 min-w-0 truncate font-mono text-[11px] leading-3.75 text-muted-foreground"
      title={branch}
    >
      {branch}
    </span>
  )
}
