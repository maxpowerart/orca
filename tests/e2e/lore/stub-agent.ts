import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import type { LoreStand } from '../../../src/main/lore/lore-test-stand.test-support'

type Run = { pid: number; cwd: string; args: string[]; prompt?: string }

export type StubAgent = {
  env: Record<string, string>
  /** Makes it the default agent, with chats instead of terminals. */
  use: (page: Page) => Promise<void>
  runs: () => Run[]
  /** The folder of the agent that got the message; waits until one has it. */
  folderOf: (message: string) => Promise<string>
}

/** A `claude` that answers without a network and notes where it runs and what it is told. */
export function createStubAgent(stand: LoreStand): StubAgent {
  const bin = stand.at('agent')
  const log = stand.at('agent.jsonl')
  const runLog = `${log}.folders.jsonl`
  const claude = join(bin, 'claude.cmd')
  mkdirSync(bin)
  writeFileSync(
    claude,
    `@echo off\r\n"${process.execPath}" "${join(process.cwd(), 'tests/e2e/lore/claude-in-folder.cjs')}" "${log}" %*\r\n`
  )
  const runs = (): Run[] =>
    existsSync(runLog)
      ? readFileSync(runLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Run)
      : []
  return {
    env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` },
    use: (page) =>
      page.evaluate(
        (command) =>
          window.__store!.getState().updateSettings({
            uiLanguage: 'en',
            agentDefaultSurface: 'chat',
            nativeChatProviders: { claude: true },
            defaultTuiAgent: 'claude',
            claudeCodeThemeSyncOffer: 'settled',
            agentCmdOverrides: { claude: command }
          }),
        claude
      ),
    runs,
    folderOf: async (message) => {
      const got = (): Run[] => runs().filter(({ prompt }) => prompt?.includes(message))
      await expect.poll(() => got().length, { timeout: 120_000, message }).toBe(1)
      return got()[0].cwd
    }
  }
}
