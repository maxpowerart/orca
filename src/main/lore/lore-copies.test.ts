import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LORE_CONFIRM_IGNORED, LORE_KEPT_PREFIX } from '../../shared/lore/lore-types'
import { loreInstances } from './lore-cli'
import {
  adoptLoreCopy,
  createLoreCopy,
  discardInterruptedCopies,
  type LoreCopyRequest
} from './lore-copy-create'
import { claimRecord, readRecord, updateRecord } from './lore-copy-records'
import { prepareLoreRemoval, resumeInterruptedRemovals } from './lore-copy-remove'
import { LoreStand, canRunLore } from './lore-test-stand.test-support'

let stand: LoreStand
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => stand.profile })
}))

const watchers = { acquireFileWatcherRemoval: async () => ({ finish: async () => undefined }) }

describe.skipIf(!canRunLore)('copies of a Lore project', { timeout: 60_000 }, () => {
  beforeAll(async () => {
    stand = await LoreStand.start()
  }, 60_000)
  afterAll(() => stand?.close())

  const request = (name: string, changes: Partial<LoreCopyRequest> = {}): LoreCopyRequest => ({
    source: stand.source,
    path: join(stand.copies, name),
    name,
    branch: { from: 'main' },
    signal: new AbortController().signal,
    onProgress: () => undefined,
    ...changes
  })
  const create = (name: string, changes?: Partial<LoreCopyRequest>) =>
    createLoreCopy(stand.settings, request(name, changes))
  const remove = async (path: string, confirmed = false): Promise<void> =>
    (await prepareLoreRemoval(path, { confirmed })).delete(watchers)

  it('starts clean on the newest server revision and leaves a dirty, unpushed source alone', async () => {
    writeFileSync(join(stand.source, 'a.txt'), 'local edit\n')
    writeFileSync(join(stand.source, 'untracked.txt'), 'mine\n')
    mkdirSync(join(stand.source, 'Saved', 'Build'), { recursive: true })
    mkdirSync(join(stand.source, 'Saved', 'Logs'))
    writeFileSync(join(stand.source, 'Saved', 'Build', 'cache.bin'), 'cache')
    writeFileSync(join(stand.source, 'Saved', 'Logs', 'log.txt'), 'log')
    const { path, branch } = await create('clean')
    expect(branch).toBe('clean')
    expect(stand.lore(path, 'status')).toContain('clean')
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('one\n')
    expect(existsSync(join(path, 'untracked.txt'))).toBe(false)
    expect(existsSync(join(path, 'Saved', 'Build', 'cache.bin'))).toBe(true)
    expect(existsSync(join(path, 'Saved', 'Logs'))).toBe(false)
    expect(readFileSync(join(stand.source, 'a.txt'), 'utf8')).toBe('local edit\n')
    expect(existsSync(join(stand.source, 'untracked.txt'))).toBe(true)
    await remove(path)
    expect(existsSync(path)).toBe(false)
    expect(await loreInstances(stand.settings.executable, stand.source)).toHaveLength(1)
  })

  it('never deletes uncommitted or unpushed work, confirmed or not', async () => {
    const { path } = await create('work')
    writeFileSync(join(path, 'new.txt'), 'work\n')
    await expect(remove(path, true)).rejects.toThrow(/Lore copy kept.*new\.txt/)
    stand.commitAll(path, 'work')
    await expect(remove(path, true)).rejects.toThrow(/not on the server/)
    expect(readFileSync(join(path, 'new.txt'), 'utf8')).toBe('work\n')
    stand.lore(path, 'push')
    await remove(path)
    expect(existsSync(path)).toBe(false)
  })

  it('deletes ignored files only after they were listed, and only that list', async () => {
    const { path } = await create('ignored')
    mkdirSync(join(path, 'cache'))
    writeFileSync(join(path, 'cache', 'one.bin'), 'one')
    await expect(remove(path, true)).rejects.toThrow(`${LORE_KEPT_PREFIX} ${LORE_CONFIRM_IGNORED}`)
    writeFileSync(join(path, 'cache', 'two.bin'), 'two')
    await expect(remove(path, true)).rejects.toThrow(LORE_CONFIRM_IGNORED)
    await expect(remove(path, false)).rejects.toThrow(LORE_CONFIRM_IGNORED)
    await remove(path, true)
    expect(existsSync(path)).toBe(false)
  })

  it('removes a link inside the copy and keeps what it points to', async () => {
    const outside = stand.at('outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep.txt'), 'keep')
    const { path } = await create('links')
    mkdirSync(join(path, 'cache'))
    symlinkSync(outside, join(path, 'cache', 'link'), 'junction')
    await expect(remove(path)).rejects.toThrow(LORE_CONFIRM_IGNORED)
    await remove(path, true)
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('refuses a folder it has no record of, the source, and a swapped copy', async () => {
    await expect(remove(stand.source, true)).rejects.toThrow(/no record/)
    const { path } = await create('swapped')
    const record = await readRecord(path)
    await updateRecord(record!, { instance: '00' })
    await expect(remove(path, true)).rejects.toThrow(/left alone/)
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
  })

  it('leaves nothing when cancelled while copying', async () => {
    const stop = new AbortController()
    const path = join(stand.copies, 'stopped')
    const made = create('stopped', { signal: stop.signal, onProgress: () => stop.abort() })
    await expect(made).rejects.toThrow('Cancelled')
    expect(existsSync(path)).toBe(false)
    expect(await readRecord(path)).toBeNull()
  })

  it('clears a copy a restart interrupted, and brings back a removal that had not begun deleting', async () => {
    const { path } = await create('restart')
    const record = await readRecord(path)
    await updateRecord(record!, { state: 'creating', owner: 'an earlier run' })
    expect(await discardInterruptedCopies(stand.settings.executable)).toEqual(['restart'])
    expect(existsSync(path)).toBe(false)

    const kept = await create('half-removed')
    const trash = join(stand.copies, '.half-removed.removing-1')
    await updateRecord((await readRecord(kept.path))!, {
      state: 'removing',
      trash,
      verified: false
    })
    const { renameSync } = await import('node:fs')
    renameSync(kept.path, trash)
    await resumeInterruptedRemovals(stand.settings.executable)
    expect(existsSync(join(kept.path, 'a.txt'))).toBe(true)
    expect((await readRecord(kept.path))?.state).toBe('ready')
  })

  it('adopts an existing copy in place and trusts none of its ignored files', async () => {
    const path = join(stand.copies, 'foreign')
    stand.lore(stand.source, 'repository', 'instance', 'clone', path)
    stand.lore(path, 'branch', 'switch', 'main', '--reset')
    rmSync(join(path, 'untracked.txt'), { force: true })
    const record = await adoptLoreCopy(stand.settings, { source: stand.source, path })
    expect(record.branch).toBe('main')
    await expect(remove(path)).rejects.toThrow(LORE_CONFIRM_IGNORED)
    await expect(
      adoptLoreCopy(stand.settings, { source: stand.source, path: stand.copies })
    ).rejects.toThrow(/not a copy/)
  })

  it('refuses a taken branch name, and works on an existing branch when asked', async () => {
    await expect(create('main')).rejects.toThrow(/already exists/)
    const record = await create('on-main', { branch: { existing: 'main' } })
    expect(record.branch).toBe('main')
    await remove(record.path)
  })

  it('lets one of two creates of a folder win', async () => {
    const results = await Promise.allSettled([create('twice'), create('twice')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(existsSync(join(stand.copies, 'twice', 'a.txt'))).toBe(true)
    await expect(claimRecord((await readRecord(join(stand.copies, 'twice')))!)).rejects.toThrow()
  })

  it('copies a project that just finished a merge, and still sees a merge that is not finished', async () => {
    const commitAndPush = (path: string, file: string): void => {
      writeFileSync(join(path, file), 'work\n')
      stand.commitAll(path, file)
      stand.lore(path, 'push')
    }
    const side = await create('side')
    commitAndPush(side.path, 'side.txt')
    const main = await create('merger', { branch: { existing: 'main' } })
    commitAndPush(main.path, 'main.txt')
    stand.lore(main.path, 'branch', 'merge', 'side', '--message', 'merge side')
    stand.lore(main.path, 'push')

    // The clone carries the source's note of its merge along.
    const { path } = await create('after-merge', { source: main.path })
    expect(existsSync(join(path, 'side.txt'))).toBe(true)
    expect(existsSync(join(path, 'main.txt'))).toBe(true)

    commitAndPush(side.path, 'more.txt')
    stand.lore(path, 'branch', 'merge', 'start', 'side', '--no-commit')
    await expect(remove(path, true)).rejects.toThrow(/A merge is not finished/)
    stand.lore(path, 'branch', 'merge', 'abort')
    await remove(path)
    expect(existsSync(path)).toBe(false)
  })
})
