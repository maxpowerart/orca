// The way people work in a Lore copy: agent chats. Everything a chat starts or shows must be in the
// copy, never in the project folder it was made from.
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Locator,
  type Page
} from '@stablyai/playwright-test'
import { canRunLore, LoreStand } from '../../../src/main/lore/lore-test-stand.test-support'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../global-teardown'
import { attachGitRepo } from '../golden-journeys/multi-window/multi-window-golden-steps'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import {
  addFiles,
  addProject,
  chooseBranch,
  cli,
  closeNotices,
  copies,
  create,
  openComposer,
  openDelete,
  openGitComposer,
  row,
  shot,
  submit
} from './lore-app'
import { createStubAgent, type StubAgent } from './stub-agent'

test.skip(
  !canRunLore || process.platform !== 'win32',
  'needs LORE_EXE, LORESERVER_EXE and LORE_TEST_DIR'
)

let stand: LoreStand
let agent: StubAgent

test.beforeAll(async () => {
  stand = await LoreStand.start()
  addFiles(stand, Number(process.env.LORE_E2E_FILES ?? 6000))
})
test.afterAll(() => stand?.close())

const runs = (): ReturnType<StubAgent['runs']> => agent.runs()
const folderOf = (message: string): Promise<string> => agent.folderOf(message)

const chat = (page: Page): Locator => page.locator('[data-native-chat-root="true"]:visible').first()

async function say(page: Page, text: string): Promise<void> {
  const root = chat(page)
  await expect(root).toBeVisible({ timeout: 60_000 })
  await closeNotices(page)
  const box = root.getByRole('textbox')
  // A chat that is still starting can replace its text box while one types.
  const typed = (): Promise<string> =>
    box.evaluate((node) => (node as HTMLTextAreaElement).value ?? node.textContent ?? '')
  await expect(async () => {
    await box.click({ force: true })
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type(text)
    expect(await typed()).toContain(text)
  }).toPass({ timeout: 60_000 })
  await page.keyboard.press('Escape') // Closes a file list that is open.
  await expect(async () => {
    if ((await typed()).includes(text)) {
      await closeNotices(page)
      await root.getByRole('button', { name: 'Send', exact: true }).click({ timeout: 2000 })
    }
    await expect.poll(typed, { timeout: 2000 }).not.toContain(text)
  }).toPass({ timeout: 60_000 })
  await expect(root).toContainText(text, { timeout: 30_000 })
}

async function newChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click({ force: true })
  await page
    .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
    .first()
    .click({ force: true })
}

const tabs = (page: Page, worktreeId: string): Promise<string[]> =>
  page.evaluate(
    (id) =>
      (window.__store!.getState().unifiedTabsByWorktree[id] ?? []).map(
        ({ contentType }) => contentType
      ),
    worktreeId
  )

async function open(page: Page, id: string): Promise<void> {
  await page.evaluate((target) => {
    window.__store!.getState().setActiveView('terminal')
    window.__store!.getState().setActiveWorktree(target)
  }, id)
}

test('agent chats of a Lore copy run in the copy', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches through a restart session.
{}, testInfo) => {
  test.setTimeout(600_000)
  agent = createStubAgent(stand)
  writeFileSync(join(stand.source, 'only-in-source.txt'), 'source\n')
  const session = createRestartSession(testInfo, agent.env)
  const gitRepo = createSeededTestRepo({ publishPath: false })
  let app: ElectronApplication | undefined
  const launch = async (): Promise<Page> => {
    const launched = await session.launch({ extraArgs: ['--lang=en-US'] })
    app = launched.app
    launched.page.on(
      'console',
      (message) => message.type() === 'error' && console.log('[app]', message.text().slice(0, 700))
    )
    await waitForSessionReady(launched.page)
    return launched.page
  }

  try {
    let page = await launch()
    await agent.use(page)
    const repoId = await addProject(page, stand.source, stand.copies)
    const sourceRow = (await page.evaluate(
      (id) => window.__store!.getState().worktreesByRepo[id][0].id,
      repoId
    ))!

    await test.step('a chat of the project folder itself', async () => {
      await newChat(page)
      await say(page, 'message-of-the-project')
      expect(await folderOf('message-of-the-project')).toBe(stand.source)
    })

    await test.step('"+" opens a chat, and a message typed during the copy arrives there', async () => {
      stand.lore(stand.source, 'branch', 'create', 'feature/doors')
      stand.lore(stand.source, 'push')
      stand.lore(stand.source, 'branch', 'switch', 'main')
      const dialog = await openComposer(page)
      await dialog.getByPlaceholder('Workspace name').fill('paint')
      await chooseBranch(page, dialog, { mode: 'Work on', value: 'feature/doors' })
      await page.waitForTimeout(500)
      await shot(page, '1-dialog')
      await dialog.getByRole('combobox', { name: 'Branch mode' }).click()
      await page.waitForTimeout(400)
      await shot(page, '1-dialog-branch-choice')
      await page.keyboard.press('Escape')
      await submit(dialog)
      expect(await copies(page)).toHaveLength(0)
      await say(page, 'typed-while-copying')
      await shot(page, '2-progress')
      expect(await folderOf('typed-while-copying')).toBe(join(stand.copies, 'paint'))
    })

    const [paint] = await copies(page)
    expect(paint).toMatchObject({ name: 'paint', branch: 'feature/doors' })
    writeFileSync(join(paint.path, 'only-in-copy.txt'), 'copy\n')
    await test.step('no terminal beside it; the row names the branch', async () => {
      expect(await tabs(page, paint.id)).toEqual(['agent-session'])
      await expect(row(page, paint.id)).toContainText('feature/doors')
      await expect(chat(page)).toContainText('Stub reply.')
      await page.waitForTimeout(500)
      await shot(page, '3-chat-in-copy')
    })

    await test.step('a second chat in the same row', async () => {
      await newChat(page)
      await say(page, 'second-chat')
      expect(await folderOf('second-chat')).toBe(paint.path)
    })

    await test.step('@ offers the files of the copy', async () => {
      const root = chat(page)
      await root.getByRole('textbox').click({ force: true })
      await page.keyboard.type('@only-in')
      await expect(page.getByRole('option', { name: /only-in-copy/ })).toBeVisible()
      await expect(page.getByRole('option', { name: /only-in-source/ })).toHaveCount(0)
      await shot(page, '4-mention')
      await page.keyboard.press('Enter')
      await page.keyboard.type(' mentioned')
      await root.getByRole('button', { name: 'Send', exact: true }).click({ force: true })
      expect(await folderOf('mentioned')).toBe(paint.path)
      expect(runs().find(({ prompt }) => prompt?.includes('mentioned'))?.prompt).toContain(
        'only-in-copy.txt'
      )
    })

    await test.step('a link of the agent opens the file of the copy', async () => {
      await chat(page)
        .getByRole('link', { name: 'the note' })
        .last()
        .click({ modifiers: ['ControlOrMeta'] })
      await expect
        .poll(() =>
          page.evaluate(() => window.__store!.getState().openFiles.map(({ filePath }) => filePath))
        )
        .toEqual([expect.stringMatching(/paint[\\/]only-in-copy\.txt$/)])
    })

    await test.step('changed files of a turn are those of the copy', async () => {
      await page.evaluate((id) => {
        const store = window.__store!.getState()
        const tab = store.unifiedTabsByWorktree[id].findLast(
          (entry) => entry.contentType === 'agent-session'
        )
        store.activateTab(tab!.id, { worktreeId: id })
      }, paint.id)
      await say(page, 'edit-file')
      await expect
        .poll(() => readFileSync(join(paint.path, 'a.txt'), 'utf8'))
        .toBe('edited by the agent\n')
      expect(readFileSync(join(stand.source, 'a.txt'), 'utf8')).toBe('one\n')
      await expect(chat(page).getByText('a.txt').last()).toBeVisible()
      await page.waitForTimeout(800)
      await shot(page, '5-changed-files')
    })

    await test.step('the file panel opens and saves files of the copy', async () => {
      await page.evaluate(() => window.__store!.getState().setRightSidebarOpen(true))
      const explorer = page.locator('[data-orca-explorer-shell]')
      const file = (name: string): Locator =>
        explorer
          .locator('[data-file-explorer-row]')
          .filter({ has: page.getByText(name, { exact: true }) })
      await expect(file('only-in-copy.txt')).toBeVisible()
      await expect(file('only-in-source.txt')).toHaveCount(0)
      await file('a.txt').click()
      const editor = page.locator('.monaco-editor:visible').first()
      await expect(editor).toContainText('edited by the agent', { timeout: 25_000 })
      await editor.click()
      await page.keyboard.press('ControlOrMeta+Home')
      await page.keyboard.type('typed in the editor ')
      await page.keyboard.press('ControlOrMeta+S')
      await expect
        .poll(() => readFileSync(join(paint.path, 'a.txt'), 'utf8'))
        .toContain('typed in the editor')
      expect(readFileSync(join(stand.source, 'a.txt'), 'utf8')).toBe('one\n')
      await shot(page, '6-file-panel')
    })

    await test.step('the CLI starts the same chat', async () => {
      const command = `worktree create --repo id:${repoId} --name by-cli --agent claude --surface chat`
      cli(session.userDataDir, ...command.split(' '), '--prompt', 'prompt-of-the-cli')
      expect(await folderOf('prompt-of-the-cli')).toBe(join(stand.copies, 'by-cli'))
      const made = (await copies(page)).find(({ name }) => name === 'by-cli')!
      await expect.poll(() => tabs(page, made.id)).toEqual(['agent-session'])
    })

    const git = await attachGitRepo(page, gitRepo, 1)
    await test.step('a git project does the same with the same settings', async () => {
      await open(page, git.primaryWorktreeId)
      const dialog = await openGitComposer(page)
      await dialog.getByPlaceholder(/^Type a name/).fill('git-side')
      await submit(dialog)
      await say(page, 'typed-in-git')
      const folder = await folderOf('typed-in-git')
      const made = await page.evaluate(
        (id) =>
          window
            .__store!.getState()
            .worktreesByRepo[id].map(({ id: worktreeId, path }) => ({ id: worktreeId, path })),
        git.repoId
      )
      const side = made.find(({ path }) => path.replaceAll('/', '\\') === folder)
      expect(side).toBeTruthy()
      expect(await tabs(page, side!.id)).toEqual(['agent-session'])
      await page.waitForTimeout(800)
      await shot(page, '7-git-side-by-side')
      const flags = (message: string): string[] =>
        runs()
          .find(({ prompt }) => prompt?.includes(message))!
          .args.filter((arg) => arg.startsWith('--'))
          .map((arg) => arg.replace(/[0-9a-f-]{32,}$/, '<id>'))
      expect(flags('typed-while-copying')).toEqual(flags('typed-in-git'))
    })

    await test.step('after a restart the chats go on in their folders', async () => {
      await session.close(app!)
      page = await launch()
      await open(page, paint.id)
      await expect(chat(page)).toContainText('second-chat', { timeout: 40_000 })
      await say(page, 'after-the-restart')
      expect(await folderOf('after-the-restart')).toBe(paint.path)
      await shot(page, '8-after-restart')
      await open(page, sourceRow)
      await expect(chat(page)).toContainText('message-of-the-project', { timeout: 40_000 })
      await say(page, 'project-after-the-restart')
      expect(await folderOf('project-after-the-restart')).toBe(stand.source)
    })

    await test.step('a row that is removed and added again', async () => {
      await open(page, paint.id)
      const dialog = await openDelete(page, paint.id)
      await shot(page, '9-delete-dialog')
      await dialog.getByRole('button', { name: 'Remove from the list, keep the folder' }).click()
      await expect
        .poll(async () => (await copies(page)).map(({ name }) => name))
        .toEqual(['by-cli'])
      const again = await openComposer(page)
      await chooseBranch(page, again, { mode: 'Use existing copy' })
      await page.waitForTimeout(400)
      await shot(page, '10-existing-copy')
      await submit(again)
      await say(page, 'chat-of-the-returned-copy')
      expect(await folderOf('chat-of-the-returned-copy')).toBe(paint.path)
      const back = (await copies(page)).find(({ path }) => path === paint.path)!
      expect(back).toMatchObject({ name: 'paint', branch: 'feature/doors' })
      expect(await tabs(page, back.id)).toEqual(['agent-session'])
    })

    await test.step('the app is closed in the middle of a copy', async () => {
      await create(page, 'half')
      await expect
        .poll(() => existsSync(join(stand.copies, 'half')), { intervals: [50], timeout: 30_000 })
        .toBe(true)
      // The whole tree at once, as in a crash or a power cut.
      const { pid } = app!.process()
      const ended = once(app!.process(), 'exit')
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
      } catch {
        // Some child had ended by itself; what counts is that the app is gone.
      }
      await ended
      await new Promise((resolve) => setTimeout(resolve, 1500))
      page = await launch()
      await page.waitForTimeout(3000)
      await shot(page, '11-after-interrupted-copy')
      expect((await copies(page)).map(({ name }) => name)).not.toContain('half')
      await expect.poll(() => existsSync(join(stand.copies, 'half'))).toBe(false)
      expect(runs().filter(({ cwd }) => cwd === join(stand.copies, 'half'))).toEqual([])
    })
  } finally {
    // A folder that is still held must not hide what failed.
    await session.dispose(app).catch((error: unknown) => console.warn(String(error)))
    cleanupTestRepository(gitRepo)
  }
})
