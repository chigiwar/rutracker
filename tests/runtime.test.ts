import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { xzAsync, unxzAsync } from 'node-liblzma'

describe('runtime', () => {
  it('supports the stack', async () => {
    const input = Buffer.from('Привет, мир! '.repeat(1000))
    const packed = await xzAsync(input)
    expect(packed.length).toBeLessThan(input.length)
    expect((await unxzAsync(packed)).equals(input)).toBe(true)

    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE VIRTUAL TABLE t USING fts5(body, content='', contentless_delete=1, detail=full)`)
    db.prepare('INSERT INTO t(rowid, body) VALUES (?, ?)').run(1, 'hello brave world')
    const match = () => db.prepare('SELECT rowid FROM t WHERE t MATCH ?').all('brave')
    expect(match()).toEqual([{ rowid: 1 }])
    db.prepare('DELETE FROM t WHERE rowid = ?').run(1)
    expect(match()).toEqual([])
    db.close()

    expect(typeof zstdCompressSync).toBe('function')
    expect(zstdDecompressSync(zstdCompressSync(input)).equals(input)).toBe(true)
  })
})
