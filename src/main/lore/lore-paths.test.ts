import { describe, expect, it } from 'vitest'
import { assertApart, isInside, toLoreCopyName } from './lore-paths'

describe('Lore copy paths', () => {
  it('turns a typed name into a folder and branch name, or refuses it', () => {
    expect(toLoreCopyName('Fix the lamp!')).toBe('Fix-the-lamp')
    expect(toLoreCopyName('../../etc')).toBe('etc')
    for (const bad of ['', '..', 'CON', 'nul.txt', 'x.cloning-1', '///']) {
      expect(() => toLoreCopyName(bad)).toThrow(/cannot name/)
    }
  })

  it('refuses a copies folder that overlaps the project', () => {
    expect(isInside('/w/project', '/w/project-2')).toBe(false)
    expect(() => assertApart('/w/project/copies/a', '/w/project')).toThrow(/must not contain/)
    expect(() => assertApart('/w', '/w/project')).toThrow(/must not contain/)
    expect(() => assertApart('/w/copies/a', '/w/project')).not.toThrow()
  })
})
