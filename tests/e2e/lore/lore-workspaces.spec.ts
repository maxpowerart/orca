import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { canRunLore, LoreStand } from '../../../src/main/lore/lore-test-stand.test-support'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { addFiles, addProject, cli, copies, create, openDelete, shot } from './lore-app'

let stand: LoreStand

test.use({ seedTestRepo: false, orcaAppExtraArgs: ['--lang=en-US'] })
test.skip(!canRunLore, 'needs LORE_EXE, LORESERVER_EXE and LORE_TEST_DIR')

test.beforeAll(async () => {
  stand = await LoreStand.start()
  addFiles(stand, Number(process.env.LORE_E2E_FILES ?? 3000))
})

test.afterAll(() => stand?.close())

test('a Lore project gives every workspace its own copy', async ({ electronApp, sharedPage }) => {
  test.setTimeout(240_000)
  const page = sharedPage
  page.on(
    'console',
    (message) => message.type() === 'error' && console.log('[app]', message.text().slice(0, 1500))
  )
  await waitForSessionReady(page)
  await page.evaluate(() =>
    window.__store!.getState().updateSettings({ uiLanguage: 'en', defaultTuiAgent: 'blank' })
  )
  const repoId = await addProject(page, stand.source, stand.copies)

  await create(page, 'fix-doors')
  await page.waitForTimeout(700)
  await expect.poll(async () => (await copies(page)).length, { timeout: 90_000 }).toBe(1)
  const [first] = await copies(page)
  expect(first).toMatchObject({
    name: 'fix-doors',
    path: join(stand.copies, 'fix-doors'),
    branch: 'fix-doors'
  })
  expect(existsSync(join(first.path, 'dir', 'b.txt'))).toBe(true)

  // The open workspace shows the copy, not the project folder.
  writeFileSync(join(first.path, 'only-in-copy.txt'), 'x\n')
  await expect(page.getByText('only-in-copy.txt')).toBeVisible({ timeout: 20_000 })
  rmSync(join(first.path, 'only-in-copy.txt'))

  await create(page, 'second-task')
  await expect.poll(async () => (await copies(page)).length, { timeout: 90_000 }).toBe(2)

  // Work that is not pushed keeps the copy, also with Force Delete.
  writeFileSync(join(first.path, 'a.txt'), 'changed\n')
  let dialog = await openDelete(page, first.id)
  await shot(page, '4-delete-dialog')
  await dialog
    .getByRole('button', { name: /^(Force )?Delete/ })
    .last()
    .click()
  await page.waitForTimeout(2500)
  await shot(page, '5-delete-refused')
  const force = page.getByRole('button', { name: /^Force Delete/ })
  if (await force.isVisible()) {
    await force.click()
    await page.waitForTimeout(2500)
  }
  expect(existsSync(join(first.path, 'a.txt'))).toBe(true)
  expect((await copies(page)).map(({ name }) => name)).toContain('fix-doors')

  // Out of the list with the folder kept, and back from the create dialog.
  await page.keyboard.press('Escape')
  dialog = await openDelete(page, first.id)
  await dialog.getByRole('button', { name: 'Remove from the list, keep the folder' }).click()
  await expect.poll(async () => (await copies(page)).length).toBe(1)
  expect(existsSync(join(first.path, 'a.txt'))).toBe(true)
  await create(page, 'fix-doors', { mode: 'Use existing copy' })
  await expect.poll(async () => (await copies(page)).length).toBe(2)
  expect((await copies(page)).map(({ path }) => path)).toContain(first.path)

  // A copy with nothing to lose goes, folder included.
  const second = (await copies(page)).find(({ name }) => name === 'second-task')!
  dialog = await openDelete(page, second.id)
  await dialog
    .getByRole('button', { name: /^Delete/ })
    .last()
    .click()
  await expect.poll(async () => (await copies(page)).length, { timeout: 60_000 }).toBe(1)
  await expect.poll(() => existsSync(second.path), { timeout: 30_000 }).toBe(false)

  // Cancelled in the middle: no row and no folder.
  await create(page, 'cancelled')
  await page
    .getByRole('button', { name: 'Cancel worktree creation' })
    .first()
    .click({ force: true })
  await expect
    .poll(() => readdirSync(stand.copies).filter((name) => name.includes('cancelled')), {
      timeout: 60_000
    })
    .toEqual([])
  expect(await copies(page)).toHaveLength(1)

  // The command an agent uses.
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  cli(userData, 'worktree', 'create', '--repo', `id:${repoId}`, '--name', 'from-cli')
  await expect
    .poll(async () => (await copies(page)).find(({ name }) => name === 'from-cli'))
    .toMatchObject({ path: join(stand.copies, 'from-cli'), branch: 'from-cli' })
  const made = (await copies(page)).find(({ name }) => name === 'from-cli')!
  writeFileSync(join(made.path, 'new.txt'), 'work\n')
  expect(() => cli(userData, 'worktree', 'rm', '--worktree', `id:${made.id}`, '--force')).toThrow()
  expect(existsSync(join(made.path, 'new.txt'))).toBe(true)
  await shot(page, '7-end')
})
