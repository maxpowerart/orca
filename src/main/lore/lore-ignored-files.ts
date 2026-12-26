import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { LoreIgnoredFolder, LoreIgnoredSummary } from '../../shared/lore/lore-types'

// Lore's scan names the files and folders .loreignore hides ("roots" here), not what is in them.
// Paths are relative to the copy, with forward slashes.

type IgnoredEntry = { path: string; root: string; stat: Stats }

const parts = (path: string): string[] => path.split(/[\\/]/).filter(Boolean)
const savedAt = (path: string): number =>
  parts(path).findIndex((part) => part.toLowerCase() === 'saved')

async function look(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Every file under the roots. Links are listed and never followed. */
async function* walk(base: string, roots: readonly string[]): AsyncGenerator<IgnoredEntry> {
  const stack = roots.map((root) => ({ path: root, root }))
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { path, root } = next
    const stat = await look(join(base, path))
    if (stat?.isDirectory()) {
      for (const name of await readdir(join(base, path))) {
        stack.push({ path: `${path}/${name}`, root })
      }
    } else if (stat) {
      yield { path, root, stat }
    }
  }
}

// The change time too: a tool may keep the size and restore the modification time.
const stamp = ({ stat }: IgnoredEntry): string => `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`

export async function writeIgnoredList(
  file: string,
  base: string,
  roots: readonly string[]
): Promise<void> {
  const lines: string[] = []
  for await (const entry of walk(base, roots)) {
    lines.push(JSON.stringify([entry.path, stamp(entry)]))
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, lines.join('\n'))
}

async function readIgnoredList(file: string): Promise<Map<string, string>> {
  try {
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
    return new Map(lines.map((line): [string, string] => JSON.parse(line)))
  } catch {
    return new Map()
  }
}

/** Ignored files made or changed since the list was written. Without a list, that is all of them. */
export async function changedIgnored(
  file: string,
  base: string,
  roots: readonly string[]
): Promise<LoreIgnoredSummary> {
  const known = await readIgnoredList(file)
  const folders = new Map<string, LoreIgnoredFolder>()
  const lines: string[] = []
  let bytes = 0
  for await (const entry of walk(base, roots)) {
    if (known.get(entry.path) === stamp(entry)) {
      continue
    }
    lines.push(`${entry.path}:${stamp(entry)}`)
    bytes += entry.stat.size
    const names = parts(entry.path)
    const at = savedAt(entry.path)
    const folder =
      at >= 0
        ? names.slice(0, Math.min(at + 2, names.length - 1)).join('/')
        : entry.path === entry.root
          ? dirname(entry.path)
          : entry.root
    const tally = folders.get(folder) ?? { folder, count: 0, bytes: 0 }
    tally.count += 1
    tally.bytes += entry.stat.size
    folders.set(folder, tally)
  }
  return {
    count: lines.length,
    bytes,
    top: [...folders.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count).slice(0, 5),
    digest: lines.length
      ? createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 16)
      : ''
  }
}

/**
 * Drops from a new copy what must not come along: everything in a Saved folder except the
 * subfolders in `keep` (build caches), and links, through which a program would write elsewhere.
 */
export async function pruneIgnored(
  base: string,
  roots: readonly string[],
  keep: readonly string[]
): Promise<void> {
  const kept = new Set(keep.map((name) => name.toLowerCase()))
  const stack = [...roots]
  for (let path = stack.pop(); path !== undefined; path = stack.pop()) {
    const full = join(base, path)
    const stat = await look(full)
    if (!stat) {
      continue
    }
    if (stat.isSymbolicLink()) {
      await unlink(full)
      continue
    }
    const at = savedAt(path)
    const below = at >= 0 ? parts(path)[at + 1] : undefined
    if (below !== undefined && !kept.has(below.toLowerCase())) {
      await rm(full, { recursive: true, force: true, maxRetries: 5 })
    } else if (stat.isDirectory()) {
      for (const name of await readdir(full)) {
        stack.push(`${path}/${name}`)
      }
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  }
  return bytes >= 1024 ** 2
    ? `${Math.round(bytes / 1024 ** 2)} MB`
    : `${Math.ceil(bytes / 1024)} KB`
}

export function describeIgnored({ count, bytes, top }: LoreIgnoredSummary): string {
  const folders = top.map((entry) => `${entry.folder} ${entry.count} (${formatBytes(entry.bytes)})`)
  return `${count} ignored files made or changed in it, ${formatBytes(bytes)}: ${folders.join(', ')}.`
}
