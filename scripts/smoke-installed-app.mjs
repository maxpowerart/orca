// Starts the installed app once with a throwaway profile and asks its window two things:
// is it the version we built, and does it have Lore support.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

const [executable, version] = process.argv.slice(2)
const port = 9333
const profile = mkdtempSync(join(tmpdir(), 'orca-smoke-'))
const home = join(profile, 'home')
mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })

const app = spawn(executable, [`--remote-debugging-port=${port}`], {
  stdio: 'inherit',
  env: {
    ...process.env,
    USERPROFILE: home,
    HOME: home,
    ORCA_E2E_USER_DATA_DIR: profile,
    ORCA_E2E_HOME_DIR: home,
    ORCA_E2E_HEADLESS: '1',
    ORCA_BACKGROUND_LAUNCH: '1'
  }
})
app.on('exit', (code) => console.log(`app exited: ${code}`))

function ask(url, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.onerror = () => reject(new Error('debugger connection failed'))
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      )
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data)
      if (message.id === 1) {
        socket.close()
        resolve(message.result?.result?.value)
      }
    }
  })
}

let answer = null
for (let attempt = 0; attempt < 90 && !answer; attempt++) {
  await sleep(1000)
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    for (const page of pages.filter(({ type }) => type === 'page')) {
      answer ??= await ask(
        page.webSocketDebuggerUrl,
        `(async () => document.querySelector('#root')?.childElementCount && window.api?.updater
          ? JSON.stringify({ version: await window.api.updater.getVersion(), lore: typeof window.api.lore?.projectInfo })
          : null)()`
      )
    }
  } catch {
    // Not up yet.
  }
}
app.kill()
console.log(`window answered: ${answer}`)
const { version: running, lore } = JSON.parse(answer ?? '{}')
if (running !== version || lore !== 'function') {
  console.error(`Expected version ${version} with Lore support.`)
  process.exit(1)
}
process.exit(0)
