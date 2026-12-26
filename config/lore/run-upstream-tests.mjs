// Runs upstream's own tests next to the files we touch. Updater tests name upstream's release
// address, which this build replaces, so they get ours for the duration of the run.
// A test that fails is run again on upstream's untouched sources: only what passes there and
// fails here is our fault. Needs a clean checkout.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

const [base, ...vitestArgs] = process.argv.slice(2)
if (!base) {
  throw new Error('usage: run-upstream-tests.mjs <upstream tag or commit> [vitest arguments]')
}
const git = (...args) =>
  execFileSync('git', args, { maxBuffer: 1 << 26 })
    .toString()
    .split('\n')
    .filter(Boolean)
if (git('status', '--porcelain', '--untracked-files=no').length > 0) {
  throw new Error('This checkout has uncommitted changes.')
}

const reports = mkdtempSync(join(tmpdir(), 'lore-upstream-tests-'))

/** Names of the tests that failed; a file that could not run at all counts as one. */
function failures(label, files) {
  const outputFile = join(reports, `${label}.json`)
  spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'config/vitest.config.ts',
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${outputFile}`,
      ...vitestArgs,
      ...files
    ],
    { stdio: 'inherit', windowsHide: true }
  )
  const { testResults, numPassedTests } = JSON.parse(readFileSync(outputFile, 'utf8'))
  if (numPassedTests === 0) {
    throw new Error('No upstream test passed; the run itself is broken.')
  }
  return testResults
    .filter((file) => file.status === 'failed')
    .flatMap((file) => {
      const failed = file.assertionResults.filter((result) => result.status === 'failed')
      const names = failed.length > 0 ? failed.map((result) => result.fullName) : ['(whole file)']
      return names.map((name) => ({ file: file.name, name: `${file.name} > ${name}` }))
    })
}

const touched = git('diff', '--name-only', '--diff-filter=M', base, 'HEAD', '--', 'src')
const folders = [...new Set(touched.map((file) => file.slice(0, file.lastIndexOf('/'))))]
const tests = [
  ...new Set(
    git(
      'ls-files',
      '--',
      ...folders.map((folder) => `:(glob)${folder}/*.test.ts*`),
      ':(glob)src/main/updater/**/*.test.ts'
    )
  )
]

let ours = []
try {
  for (const file of tests) {
    const text = readFileSync(file, 'utf8')
    const adapted = text
      .replaceAll('.toBe(MAIN_RELEASE_REPO)', ".toBe('maxpowerart/orca')")
      .replace(/stablyai(\\?\/)orca(\1releases)/g, 'maxpowerart$1orca$2')
    if (adapted !== text) {
      writeFileSync(file, adapted)
    }
  }
  const failed = failures('ours', tests)
  if (failed.length > 0) {
    git('checkout', '--quiet', base, '--', ...touched, ...tests)
    const upstream = new Set(
      failures('upstream', [...new Set(failed.map(({ file }) => file))]).map(({ name }) => name)
    )
    ours = failed.map(({ name }) => name).filter((name) => !upstream.has(name))
    console.log(`${upstream.size} of these tests also fail on untouched upstream sources.`)
  }
} finally {
  git('checkout', '--quiet', 'HEAD', '--', ...touched, ...tests)
  rmSync(reports, { recursive: true, force: true })
}
if (ours.length > 0) {
  console.error(`Broken by our changes:\n${ours.join('\n')}`)
  process.exit(1)
}
console.log(`Upstream tests near ${touched.length} touched files: nothing broken by our changes.`)
