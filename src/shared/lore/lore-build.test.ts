import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { getReleaseRepoForChannel, RELEASE_CHANNELS } from '../updater/release-channel'
import { assertLoreUpdateFeed, LORE_RELEASE_REPO, LORE_RELEASES_URL } from './lore-build'

describe('update source of the Lore build', () => {
  it('accepts only our releases and a local build', () => {
    expect(assertLoreUpdateFeed(`${LORE_RELEASES_URL}/latest/download`)).toContain(
      LORE_RELEASE_REPO
    )
    expect(assertLoreUpdateFeed('http://127.0.0.1:5123/feed')).toContain('5123')
    for (const url of [
      'https://github.com/stablyai/orca/releases/latest/download',
      'https://github.com/stablyai/orca-hourly/releases/download/v1',
      'http://github.com/maxpowerart/orca/releases/latest/download',
      `https://github.com/${LORE_RELEASE_REPO}-other/releases/download/v1`
    ]) {
      expect(() => assertLoreUpdateFeed(url)).toThrow('Refused')
    }
  })

  it('looks for every release channel in our repository', () => {
    expect(new Set(RELEASE_CHANNELS.map(getReleaseRepoForChannel))).toEqual(
      new Set([LORE_RELEASE_REPO])
    )
  })

  it('leaves no upstream release address in the updater, also after an upstream change', () => {
    const files = execFileSync('git', [
      'grep',
      '-lE',
      'stablyai.{1,3}orca[^ ]*releases',
      '--',
      'src/main/updater'
    ])
      .toString()
      .split('\n')
      .filter((file) => file && !/\.test\.|fixture|test-/.test(file))
    expect(files).toEqual([])
  })
})
