import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import type { LoreStand } from '../../../src/main/lore/lore-test-stand.test-support'
import { openSidebarWorkspaceComposer } from '../workspaces/sidebar/sidebar-project-dialog'

/** Set LORE_E2E_SHOTS to a folder to keep pictures of each step. */
const shots = process.env.LORE_E2E_SHOTS

/** Closes the notices that cover the corner of the sidebar and take the clicks meant for a row. */
export async function closeNotices(page: Page): Promise<void> {
  for (const name of ['Not now', 'Later', 'Got it']) {
    const notice = page.getByRole('button', { name, exact: true }).last()
    if (await notice.isVisible()) {
      // It may still be sliding in from outside the window.
      await notice.evaluate((element) => (element as HTMLElement).click())
      await expect(notice).toBeHidden()
    }
  }
}

export async function shot(page: Page, name: string): Promise<void> {
  if (shots) {
    await closeNotices(page)
    await page.screenshot({ path: join(shots, `${name}.png`) })
  }
}

export type Row = { id: string; name: string; path: string; branch?: string }

export const copies = (page: Page): Promise<Row[]> =>
  page.evaluate(() =>
    Object.values(window.__store!.getState().worktreesByRepo)
      .flat()
      .filter((row) => row.loreBranch)
      .map((row) => ({
        id: row.id,
        name: row.displayName,
        path: row.path,
        branch: row.loreBranch
      }))
  )

export const row = (page: Page, id: string): Locator =>
  page.locator(`[role="option"][data-worktree-id=${JSON.stringify(id)}]`)

export async function openDelete(page: Page, id: string): Promise<Locator> {
  await closeNotices(page)
  const target = row(page, id)
  const scope = target.locator('[data-worktree-context-menu-scope="worktree"]').first()
  await ((await scope.count()) > 0 ? scope : target).click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: /^Delete/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog').filter({ has: page.locator('[data-lore-delete-review]') })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Checking for work that is not pushed')).toBeHidden()
  await page.waitForTimeout(400)
  return dialog
}

/** The CLI of this build against the app under test, and never against an Orca that is already running. */
export function cli(userData: string, ...args: string[]): unknown {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('ORCA_'))
  )
  const output = execFileSync(process.execPath, ['out/cli/index.js', ...args, '--json'], {
    env: { ...env, ORCA_USER_DATA_PATH: userData },
    windowsHide: true
  })
  return JSON.parse(output.toString())
}

export async function openGitComposer(page: Page): Promise<Locator> {
  await openSidebarWorkspaceComposer(page)
  return page.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
}

export async function openComposer(page: Page): Promise<Locator> {
  const dialog = await openGitComposer(page)
  await expect(dialog.locator('[data-lore-branch-section]')).toBeVisible()
  return dialog
}

export type LoreChoice = {
  mode: 'New branch from' | 'Work on' | 'Use existing copy'
  value?: string
}

export async function chooseBranch(page: Page, dialog: Locator, choice: LoreChoice): Promise<void> {
  await dialog.getByRole('combobox', { name: 'Branch mode' }).click()
  await page.getByRole('option', { name: choice.mode }).click()
  if (choice.value) {
    await dialog.getByRole('combobox', { name: 'Lore branch' }).click()
    await page.getByRole('option', { name: choice.value }).click()
  }
}

export async function submit(dialog: Locator): Promise<void> {
  await dialog
    .getByRole('button', { name: /^Create( |$)/ })
    .last()
    .click()
  await expect(dialog).toBeHidden({ timeout: 20_000 })
}

export async function create(page: Page, name: string, choice?: LoreChoice): Promise<void> {
  const dialog = await openComposer(page)
  await dialog.getByPlaceholder('Workspace name').fill(name)
  if (choice) {
    await chooseBranch(page, dialog, choice)
  }
  await submit(dialog)
}

/** Adds the folder as a project whose copies go to `copies`, and opens it. */
export async function addProject(page: Page, source: string, copies: string): Promise<string> {
  return page.evaluate(
    async ({ path, folder }) => {
      const store = window.__store!
      const repo = await store.getState().addNonGitFolder(path)
      await store.getState().updateRepo(repo!.id, { worktreeBasePath: folder })
      await store.getState().fetchWorktrees(repo!.id)
      const main = store.getState().worktreesByRepo[repo!.id]?.[0]
      if (main) {
        store.getState().setActiveWorktree(main.id)
      }
      return repo!.id
    },
    { path: source, folder: copies }
  )
}

/** Many small files, so that a copy takes long enough to act while it is being made. */
export function addFiles(stand: LoreStand, count: number): void {
  for (let index = 0; index < count; index++) {
    const dir = join(stand.source, 'many', String(index % 100))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${index}.txt`), `file ${index}\n`)
  }
  stand.commitAll(stand.source, 'many files')
  stand.lore(stand.source, 'push')
}
