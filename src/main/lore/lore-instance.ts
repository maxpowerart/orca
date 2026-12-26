import { readFile, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { runLore } from './lore-cli'
import { assertPlainDirectory, pathExists } from './lore-paths'

export const LONG_MS = 60 * 60_000

export async function instanceId(path: string): Promise<string | null> {
  try {
    return (await readFile(join(path, '.lore', 'instance'))).toString('hex')
  } catch {
    return null
  }
}

/** Unregisters the copy and deletes its folder. Links inside are removed, never followed. */
export async function deleteInstance(lore: string, path: string, source: string): Promise<void> {
  const instance = await instanceId(path)
  // A half-made clone may still carry the source's id; Lore would then unregister the source.
  if (instance && instance !== (await instanceId(source))) {
    // From outside: Lore refuses to delete the instance it is started in.
    try {
      await runLore(
        lore,
        dirname(path),
        ['--repository', path, 'repository', 'instance', 'delete'],
        { timeoutMs: LONG_MS }
      )
    } catch (error) {
      if (await pathExists(path)) {
        throw error
      }
    }
  }
  await deleteFolder(path)
}

export async function deleteFolder(path: string): Promise<void> {
  if (!(await pathExists(path))) {
    return
  }
  await assertPlainDirectory(path)
  await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/** Lore clones into <name>.cloning-<id> with a .lock beside it, and leaves both when stopped. */
export async function unfinishedClones(path: string): Promise<string[]> {
  const start = `${basename(path)}.cloning-`.toLowerCase()
  const entries = await readdir(dirname(path)).catch(() => [])
  return entries.filter(
    (entry) =>
      entry.toLowerCase().startsWith(start) &&
      /^[0-9a-f]{32}(\.lock)?$/i.test(entry.slice(start.length))
  )
}
