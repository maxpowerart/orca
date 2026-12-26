import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { LoreError } from './lore-cli'
import { loreDataFolder } from './lore-settings'

/** What Orca knows about a copy; kept in the profile, never inside the copy, so a scan stays clean. */
export type LoreCopyRecord = {
  path: string
  source: string
  name: string
  branch: string
  state: 'creating' | 'ready' | 'removing'
  /** Process and start time of the create; a record of another process was interrupted. */
  owner: string
  /** Unfinished clones that were there before this create, and are not its own. */
  leftovers?: string[]
  instance?: string
  /** Last revision that is on the server for certain. */
  base: string | null
  fromId: string | null
  branchId?: string
  /** Local ends of the branches when the copy was made. */
  known: Record<string, string>
  trash?: string
  /** The trash passed its last check, so an interrupted removal may be finished. */
  verified?: boolean
}

export const thisProcess = `${process.pid}:${Math.round(Date.now() - process.uptime() * 1000)}`

const keyOf = (path: string): string => {
  const full = resolve(path)
  return createHash('sha256')
    .update(process.platform === 'win32' ? full.toLowerCase() : full)
    .digest('hex')
    .slice(0, 24)
}

const recordFile = (path: string): string => join(loreDataFolder(), `${keyOf(path)}.json`)

/** Ignored files a new copy came with, so that removal can tell which ones were made in it. */
export const ignoredListFile = (path: string): string =>
  join(loreDataFolder(), `${keyOf(path)}.ignored.jsonl`)

export async function readRecord(path: string): Promise<LoreCopyRecord | null> {
  try {
    return JSON.parse(await readFile(recordFile(path), 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Fails when a record exists, which is what stops two creates of one folder. */
export async function claimRecord(record: LoreCopyRecord): Promise<void> {
  await mkdir(loreDataFolder(), { recursive: true })
  const handle = await open(recordFile(record.path), 'wx').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') {
      throw new LoreError('exists', `A copy at ${record.path} is already being made or exists.`)
    }
    throw error
  })
  try {
    await handle.writeFile(JSON.stringify(record, null, 2))
  } finally {
    await handle.close()
  }
}

export async function updateRecord(
  record: LoreCopyRecord,
  changes: Partial<LoreCopyRecord>
): Promise<void> {
  Object.assign(record, changes)
  const file = recordFile(record.path)
  await writeFile(`${file}.tmp`, JSON.stringify(record, null, 2))
  await rename(`${file}.tmp`, file)
}

export async function deleteRecord(path: string): Promise<void> {
  await rm(ignoredListFile(path), { force: true })
  await rm(recordFile(path), { force: true })
}

export async function listRecords(): Promise<LoreCopyRecord[]> {
  const files = await readdir(loreDataFolder()).catch(() => [])
  const records: LoreCopyRecord[] = []
  for (const file of files.filter((name) => /^[0-9a-f]{24}\.json$/.test(name))) {
    try {
      records.push(JSON.parse(await readFile(join(loreDataFolder(), file), 'utf8')))
    } catch (error) {
      console.warn(`[lore] unreadable copy record ${file}:`, error)
    }
  }
  return records
}
