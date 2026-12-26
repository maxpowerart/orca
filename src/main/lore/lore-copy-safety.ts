import { loreBranches, loreInstances, loreStatus, type LoreStatus } from './lore-cli'
import type { LoreCopyRecord } from './lore-copy-records'

/**
 * Every reason the copy may hold work that exists nowhere else; an empty list means it is safe to
 * delete. Anything that cannot be established counts as a reason.
 */
export async function reasonsToKeep(
  lore: string,
  path: string,
  record: LoreCopyRecord
): Promise<{ status: LoreStatus; reasons: string[] }> {
  const status = await loreStatus(lore, path, { scan: true })
  const reasons: string[] = []
  if (status.changed) {
    const more = status.files.length > 5 ? ', …' : ''
    reasons.push(
      `${status.changed} changed or untracked files: ${status.files.slice(0, 5).join(', ')}${more}.`
    )
  }
  if (status.staged) {
    reasons.push('There are staged changes.')
  }
  if (status.merging) {
    reasons.push('A merge is not finished.')
  }
  if (!status.remoteUsable) {
    reasons.push('The Lore server did not answer, so nothing proves the work is pushed.')
    return { status, reasons }
  }
  const [local, remote, instances] = await Promise.all([
    loreBranches(lore, path, { remote: false }),
    loreBranches(lore, path, { remote: true }),
    loreInstances(lore, path)
  ])
  const onServer = new Map(remote.map((branch) => [branch.id, branch.latest]))
  const heads = new Set(onServer.values())
  if (status.remoteBranchExists) {
    if (status.localAhead) {
      reasons.push(`Branch ${status.branch} has revisions that are not pushed.`)
    } else if (
      status.local !== status.remote &&
      !heads.has(status.local) &&
      status.localNumber >= status.remoteNumber
    ) {
      reasons.push(`Branch ${status.branch} differs from the server.`)
    }
  } else if (status.local === record.base && !(record.fromId && onServer.has(record.fromId))) {
    reasons.push('The branch this copy started from is no longer on the server.')
  } else if (status.local !== record.base && !heads.has(status.local)) {
    // Lore reports "not ahead" for a branch the server has never seen, so that flag proves nothing.
    reasons.push(`Branch ${status.branch} is not on the server and has revisions of its own.`)
  }
  // Copies share the branches, so another branch made in this copy is still visible.
  const elsewhere = new Set(
    instances.filter((entry) => entry.id !== record.instance).map((entry) => entry.branchId)
  )
  for (const branch of local) {
    const settled =
      branch.id === status.branchId ||
      onServer.get(branch.id) === branch.latest ||
      elsewhere.has(branch.id) ||
      record.known[branch.id] === branch.latest
    const mine =
      branch.id === record.branchId ||
      branch.stack.some((entry) => entry.branch === record.branchId)
    if (!settled && mine && branch.latest !== record.base && !heads.has(branch.latest)) {
      reasons.push(`Branch ${branch.name}, made from this copy, is not pushed.`)
    }
  }
  return { status, reasons }
}
