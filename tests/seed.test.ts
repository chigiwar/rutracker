import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb } from '../src/core/schema'
import { installSeed } from '../src/core/seed'

let dir: string
let seed: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rt-seed-'))
  seed = join(dir, 'seed.db')
  file = join(dir, 'rutracker.db')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function create(path: string, ...titles: string[]) {
  const db = openDb(path, 'rw')
  const add = db.prepare("INSERT INTO release VALUES (?, ?, '', 0, 0, 0, 0, x'', 0, x'')")
  titles.forEach((title, i) => add.run(i + 1, title))
  db.close()
}
function titles(path: string) {
  const db = openDb(path, 'rw')
  const rows = db.prepare('SELECT title FROM release').all()
  db.close()
  return rows.map((r) => r.title)
}

describe('installSeed', () => {
  it('does nothing in a build without a database', () => {
    installSeed(seed, file)
    expect(existsSync(file)).toBe(false)
  })
  it('fills a missing database, also after a copy that was cut short', () => {
    create(seed, 'seed')
    writeFileSync(`${file}-seed`, 'partial')
    installSeed(seed, file)
    expect(titles(file)).toEqual(['seed'])
    expect(titles(seed)).toEqual(['seed'])
    expect(readdirSync(dir).sort()).toEqual(['rutracker.db', 'seed.db'])
  })
  it('replaces a database without releases', () => {
    create(seed, 'seed')
    create(file)
    installSeed(seed, file)
    expect(titles(file)).toEqual(['seed'])
  })
  it('keeps a database with releases', () => {
    create(seed, 'seed')
    create(file, 'mine')
    installSeed(seed, file)
    expect(titles(file)).toEqual(['mine'])
  })
  it('keeps a database it cannot read', () => {
    create(seed, 'seed')
    writeFileSync(file, 'not a database, but somebody put it here')
    expect(() => installSeed(seed, file)).toThrow()
    expect(existsSync(file)).toBe(true)
  })
})
