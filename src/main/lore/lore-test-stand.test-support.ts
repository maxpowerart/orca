import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LoreSettings } from './lore-settings'

/**
 * A loopback-only Lore server with one small repository. Needs LORE_EXE, LORESERVER_EXE and
 * LORE_TEST_DIR; without them the tests that use it are skipped.
 */
const { LORE_EXE = '', LORESERVER_EXE = '', LORE_TEST_DIR = '' } = process.env
export const canRunLore = Boolean(LORE_EXE && LORESERVER_EXE && LORE_TEST_DIR)

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })

export class LoreStand {
  readonly dir = realpathSync.native(mkdtempSync(join(LORE_TEST_DIR, 'stand-')))
  readonly source = this.at('source')
  readonly copies = this.at('copies')
  readonly profile = this.at('profile')
  readonly settings: LoreSettings = {
    executable: LORE_EXE,
    baseBranch: 'main',
    keepSaved: ['Build']
  }
  private server: ChildProcess | null = null

  at(...parts: string[]): string {
    return join(this.dir, ...parts)
  }

  lore(cwd: string, ...args: string[]): string {
    return execFileSync(LORE_EXE, ['--non-interactive', ...args], {
      cwd,
      windowsHide: true,
      stdio: 'pipe'
    }).toString()
  }

  commitAll(cwd: string, message: string): void {
    this.lore(cwd, 'stage', '--scan', '.')
    this.lore(cwd, 'commit', message)
  }

  static async start(): Promise<LoreStand> {
    const stand = new LoreStand()
    for (const name of ['config', 'store', 'global', 'copies', 'source', 'profile']) {
      mkdirSync(stand.at(name))
    }
    // Keeps the person's own Lore configuration out of the tests.
    process.env.LORE_GLOBAL_PATH = stand.at('global')
    process.env.ORCA_LORE_EXECUTABLE = LORE_EXE
    const port = await freePort()
    const http = await freePort()
    const store = JSON.stringify(stand.at('store'))
    writeFileSync(
      stand.at('config', 'local.toml'),
      [
        `[server.quic]\nhost = "127.0.0.1"\nport = ${port}`,
        `[server.grpc]\nhost = "127.0.0.1"\nport = ${port}`,
        `[server.http]\nhost = "127.0.0.1"\nport = ${http}`,
        `[immutable_store.local]\npath = ${store}\nflush_delay_seconds = 1`,
        `[mutable_store.local]\npath = ${store}\nflush_delay_seconds = 1\n`
      ].join('\n')
    )
    stand.server = spawn(LORESERVER_EXE, ['--config', stand.at('config')], {
      windowsHide: true,
      stdio: 'ignore'
    })
    await untilListening(port)
    const url = `lore://127.0.0.1:${port}`
    stand.lore(
      stand.dir,
      'shared-store',
      'create',
      url,
      '--path',
      stand.at('shared'),
      '--make-default',
      'false'
    )
    stand.lore(
      stand.source,
      'repository',
      'create',
      `${url}/test-${port}`,
      '--use-shared-store',
      '--shared-store-path',
      stand.at('shared')
    )
    mkdirSync(join(stand.source, 'dir'))
    writeFileSync(join(stand.source, 'a.txt'), 'one\n')
    writeFileSync(join(stand.source, 'dir', 'b.txt'), 'two\n')
    writeFileSync(join(stand.source, '.loreignore'), 'Saved\ncache\n')
    stand.commitAll(stand.source, 'first')
    stand.lore(stand.source, 'push')
    return stand
  }

  async stopServer(): Promise<void> {
    const { server } = this
    if (!server || server.exitCode !== null) {
      return
    }
    await sleep(1500) // A killed server loses what it has not flushed.
    const gone = new Promise((resolve) => server.once('exit', resolve))
    server.kill()
    await gone
  }

  async close(): Promise<void> {
    await this.stopServer()
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

async function untilListening(port: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const up = await new Promise<boolean>((resolve) => {
      const socket = createConnection(port, '127.0.0.1')
      socket
        .on('connect', () => {
          socket.destroy()
          resolve(true)
        })
        .on('error', () => resolve(false))
    })
    if (up) {
      return
    }
    await sleep(100)
  }
  throw new Error('loreserver did not start')
}
