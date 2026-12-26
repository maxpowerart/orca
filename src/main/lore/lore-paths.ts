import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { LoreError } from './lore-cli'

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9_-])?$/
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** One name for the folder and the branch, from what a person typed. */
export function toLoreCopyName(text: string): string {
  const name = text
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64)
    .replace(/[^A-Za-z0-9_-]+$/, '')
    .replace(/-+$/, '')
  // Lore calls a clone it has not finished <name>.cloning-<id>.
  if (!NAME.test(name) || RESERVED.test(name) || name.toLowerCase().includes('.cloning-')) {
    throw new LoreError(
      'invalid_name',
      `"${text}" cannot name a folder and a Lore branch. Use Latin letters, digits, dot, dash and underscore.`
    )
  }
  return name
}

const comparable = (path: string): string =>
  process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)

export const samePath = (a: string, b: string): boolean => comparable(a) === comparable(b)

export function isInside(parent: string, child: string): boolean {
  const rel = relative(comparable(parent), comparable(child))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function assertApart(folder: string, source: string): void {
  if (samePath(folder, source) || isInside(folder, source) || isInside(source, folder)) {
    throw new LoreError(
      'source_overlap',
      `${folder} and the project folder ${source} must not contain each other.`
    )
  }
}

/** Refuses a path with a symlink or junction in any component, the last one included. */
export async function assertPlainDirectory(path: string): Promise<void> {
  const full = resolve(path)
  const { root } = parse(full)
  let current = root
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      throw new LoreError('path_missing', `${current} cannot be read (${error.code}).`)
    })
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new LoreError('link_in_path', `${current} is a link or not a folder.`)
    }
  }
  // Catches what lstat does not call a link, such as mount points and short names.
  if (!samePath(await realpath(full), full)) {
    throw new LoreError('link_in_path', `${full} resolves to another place.`)
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export function resolveCopiesFolder(repo: { path: string; worktreeBasePath?: string }): string {
  const own = repo.worktreeBasePath?.trim()
  if (own) {
    return resolve(repo.path, own)
  }
  const parent = process.platform === 'win32' ? parse(resolve(repo.path)).root : dirname(repo.path)
  return join(parent, 'Workspaces', basename(resolve(repo.path)))
}
