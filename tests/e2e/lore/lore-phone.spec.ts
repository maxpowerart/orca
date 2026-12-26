// The phone with a Lore project, seen from the desktop: the requests the released app sends, and the
// pages it shows, which this build serves.
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { agentLaunchCreateParams } from '../../../mobile/src/session/agent-launch/agent-launch-request'
import { canRunLore, LoreStand } from '../../../src/main/lore/lore-test-stand.test-support'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../src/shared/remote-runtime/protocol/protocol-version'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { RuntimeWorktreePsSummary } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { pairMobileClient } from '../remote/mobile-mirror/paired-mobile-client'
import { createDesktopMobilePairingOffer } from '../remote/paired-runtime/client-hosts/paired-electron-client'
import { addProject } from './lore-app'
import { openPhonePage } from './phone-page'
import { createStubAgent } from './stub-agent'

test.skip(
  !canRunLore || process.platform !== 'win32',
  'needs LORE_EXE, LORESERVER_EXE and LORE_TEST_DIR'
)

const shots = process.env.LORE_E2E_SHOTS

let stand: LoreStand
test.beforeAll(async () => {
  stand = await LoreStand.start()
})
test.afterAll(() => stand?.close())

test('the phone works in Lore copies', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches through a restart session.
{}, testInfo) => {
  test.setTimeout(400_000)
  const agent = createStubAgent(stand)
  const session = createRestartSession(testInfo, agent.env)
  const launch = async (): Promise<Page> => {
    const launched = await session.launch({ extraArgs: ['--lang=en-US'] })
    app = launched.app
    await waitForSessionReady(launched.page)
    return launched.page
  }
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const desktop = await launch()
    await agent.use(desktop)
    const repoId = await addProject(desktop, stand.source, stand.copies)
    const offer = await createDesktopMobilePairingOffer(desktop)
    const phone = pairMobileClient(offer)
    const rows = async (): Promise<RuntimeWorktreePsSummary[]> =>
      (await phone.call<{ worktrees: RuntimeWorktreePsSummary[] }>('worktree.ps', { limit: 1000 }))
        .worktrees
    const named = async (name: string): Promise<RuntimeWorktreePsSummary> =>
      (await rows()).find(({ displayName }) => displayName === name)!
    const remove = (id: string) =>
      phone.request('worktree.rm', { worktree: `id:${id}`, force: true, runHooks: false }, 60_000)

    await test.step('the protocol is that of upstream', async () => {
      expect(await phone.call('status.get')).toMatchObject({
        protocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleMobileVersion: expect.any(Number)
      })
      expect(MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION).toBe(2)
    })

    await test.step('a new workspace is a copy, and its chat runs there', async () => {
      const create = {
        repo: `id:${repoId}`,
        setupDecision: 'inherit' as const,
        name: 'from-phone',
        displayName: 'from-phone',
        displayNameKind: 'user' as const
      }
      await phone.call(
        'agent.launch',
        agentLaunchCreateParams('claude', create, null, {
          text: 'first-from-the-phone',
          delivery: 'submit'
        }),
        60_000
      )
      expect(await agent.folderOf('first-from-the-phone')).toBe(join(stand.copies, 'from-phone'))
      expect(await named('from-phone')).toMatchObject({
        branch: 'from-phone',
        path: join(stand.copies, 'from-phone')
      })
    })

    await test.step('an older app, which starts a terminal, gets a copy too', async () => {
      await phone.call(
        'worktree.create',
        { repo: `id:${repoId}`, name: 'old-app', setupDecision: 'inherit', startupAgent: 'claude' },
        60_000
      )
      await expect
        .poll(() => agent.runs().some(({ cwd }) => cwd === join(stand.copies, 'old-app')))
        .toBe(true)
    })

    await test.step('no copy: a clear refusal, and nothing starts in the project folder', async () => {
      const before = (await rows()).length
      const refused = await phone.request(
        'agent.launchReplay',
        agentLaunchCreateParams(
          'claude',
          {
            repo: `id:${repoId}`,
            setupDecision: 'inherit',
            name: 'lost',
            baseBranch: 'no-such-branch'
          },
          createStructuredAgentSessionOperationId(randomUUID, Date.now())
        ),
        60_000
      )
      expect(refused).toMatchObject({
        ok: false,
        error: { message: 'The Lore server has no branch no-such-branch.' }
      })
      expect((await rows()).length).toBe(before)
      expect(agent.runs().filter(({ cwd }) => cwd === stand.source)).toEqual([])
    })

    await test.step('files are those of the copy', async () => {
      const { worktreeId, path } = await named('from-phone')
      writeFileSync(join(path, 'only-in-copy.txt'), 'copy\n')
      writeFileSync(join(stand.source, 'only-in-source.txt'), 'source\n')
      const worktree = `id:${worktreeId}`
      const listed = JSON.stringify(await phone.call('files.list', { worktree }))
      expect(listed).toContain('only-in-copy.txt')
      expect(listed).not.toContain('only-in-source.txt')
      const file = await phone.call('files.read', { worktree, relativePath: 'only-in-copy.txt' })
      expect(file).toMatchObject({ content: 'copy\n' })
    })

    await test.step('work that is not saved is never deleted', async () => {
      const { worktreeId, path } = await named('from-phone')
      for (let attempt = 0; attempt < 2; attempt++) {
        const refused = await remove(worktreeId)
        expect(refused).toMatchObject({
          ok: false,
          error: { message: expect.stringMatching(/^Lore copy kept\. .*only-in-copy\.txt/) }
        })
        expect(existsSync(join(path, 'only-in-copy.txt'))).toBe(true)
      }
      const old = await named('old-app')
      expect(await remove(old.worktreeId)).toMatchObject({ ok: true })
      expect(existsSync(old.path)).toBe(false)
    })

    await test.step('the phone stays paired when the app starts again', async () => {
      await session.close(app!)
      await launch()
      await expect.poll(async () => (await named('from-phone')).branch).toBe('from-phone')
    })

    await test.step('the pages of the phone', async () => {
      if (!existsSync('out/mobile-web/manifest.json')) {
        console.warn('not checked: pnpm run build:mobile-web has not run')
        return
      }
      const { page, close } = await openPhonePage(phone, offer)
      const picture = async (name: string): Promise<void> => {
        await page.waitForTimeout(800)
        if (shots) {
          await page.screenshot({ path: join(shots, `phone-${name}.png`) })
        }
      }
      const button = (name: string | RegExp): Locator =>
        page.getByRole('button', { name, exact: typeof name === 'string' })
      const backToList = async (): Promise<void> => {
        await expect(async () => {
          if (!(await button('New workspace').isVisible())) {
            await button(/^Back/).first().click({ timeout: 1000 })
          }
          await expect(button('New workspace')).toBeVisible({ timeout: 1500 })
        }).toPass({ timeout: 20_000 })
      }
      const makeWorkspace = async (name: string): Promise<void> => {
        await button('New workspace').click()
        await page.getByPlaceholder('Type a name or search a source').click()
        await page
          .getByRole('textbox', { name: 'Name' })
          .or(page.getByRole('textbox').last())
          .last()
          .fill(name)
        await picture('2-new')
        await page.getByText('Done', { exact: true }).last().click()
        await button('Create').last().click()
        await expect(page.getByRole('textbox', { name: 'Ask anything' })).toBeVisible({
          timeout: 40_000
        })
        // The list stays on the page until the chat has slid over it.
        await expect(button('New workspace')).toBeHidden({ timeout: 20_000 })
        await page.waitForTimeout(1000)
      }

      await expect(page.getByText('from-phone', { exact: true })).toBeVisible({ timeout: 20_000 })
      await picture('1-list')

      await makeWorkspace('page made')
      await page.getByRole('textbox', { name: 'Ask anything' }).fill('said-on-the-page')
      await button(/^Send/).last().click()
      expect(await agent.folderOf('said-on-the-page')).toBe(join(stand.copies, 'page-made'))
      await picture('3-chat')
      await button(/^\d+ tab/).click()
      await picture('4-panel')
      await button('Files').click()
      await button('Preview file a.txt').waitFor()
      await expect(page.getByText('only-in-source.txt')).toHaveCount(0)
      await picture('5-files')
      await backToList()

      // The name is taken by a folder and a branch.
      await makeWorkspace('from-phone')
      await expect
        .poll(async () => (await rows()).map(({ branch }) => branch))
        .toContain('from-phone-2')
      await backToList()

      const { path } = (await rows()).find(({ branch }) => branch === 'from-phone')!
      await page.waitForTimeout(1000) // The list slides in.
      await button(/^from-phone/)
        .filter({ hasText: 'first-from-the-phone' })
        .click({ delay: 900 })
      await picture('6-menu')
      await page.getByText('Delete', { exact: true }).last().click()
      await picture('7-delete')
      await page.getByText('Delete', { exact: true }).last().click()
      await expect(page.getByText(/Lore copy kept.*only-in-copy\.txt/)).toBeVisible()
      await picture('8-refused')
      expect(existsSync(join(path, 'only-in-copy.txt'))).toBe(true)
      await close()
    })
  } finally {
    await session.dispose(app).catch((error: unknown) => console.warn(String(error)))
  }
})
