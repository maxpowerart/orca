import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export type LoreSettings = {
  executable: string
  baseBranch: string
  /** Subfolders of an ignored Saved folder that a new copy keeps, such as build caches. */
  keepSaved: string[]
}

export const loreDataFolder = (): string =>
  join(getAppEnvironment().getPath('userData'), 'lore-copies')

/** `lore-copies/settings.json` in the profile; every field is optional. */
export async function readLoreSettings(): Promise<LoreSettings> {
  let own: Partial<LoreSettings> = {}
  try {
    own = JSON.parse(await readFile(join(loreDataFolder(), 'settings.json'), 'utf8'))
  } catch {
    // Without the file, or with a broken one, the defaults apply.
  }
  return {
    executable: process.env.ORCA_LORE_EXECUTABLE || own.executable || 'lore',
    baseBranch: own.baseBranch || 'main',
    keepSaved: Array.isArray(own.keepSaved) ? own.keepSaved : ['Build']
  }
}
