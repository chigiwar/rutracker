import { describe, expect, it } from 'vitest'
import { cosine, scanBits, toBits, toInt8 } from '../src/core/semantic/codes.ts'

let seed = 1
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
function unit(dims: number): Float32Array {
  const v = Float32Array.from({ length: dims }, () => random() - 0.5)
  const norm = Math.hypot(...v)
  return v.map((x) => x / norm)
}
const popcount = (x: number) => (x >>> 0).toString(2).replaceAll('0', '').length

describe('toInt8 and cosine', () => {
  it('keep the direction of a vector', () => {
    for (let i = 0; i < 50; i++) {
      const v = unit(384)
      expect(cosine(v, toInt8(v))).toBeGreaterThan(0.999)
    }
  })

  it('agree with the exact cosine', () => {
    const a = unit(384)
    const b = unit(384)
    expect(cosine(a, toInt8(b))).toBeCloseTo(a.reduce((sum, x, i) => sum + x * b[i], 0), 2)
  })

  it('give 0 for a zero vector', () => {
    expect(cosine(unit(8), toInt8(new Float32Array(8)))).toBe(0)
  })
})

describe('toBits', () => {
  it('compares every number with the mean', () => {
    const v = new Float32Array(64)
    v[0] = 1
    v[33] = 1
    v[63] = 0.5
    const mean = new Float32Array(64)
    mean[63] = 0.6
    expect([...toBits(v, mean)]).toEqual([1, 2])
  })
})

describe('scanBits', () => {
  const words = 12
  const count = 10_000
  const codes = Uint32Array.from({ length: count * words }, () => Math.floor(random() * 2 ** 32))
  const query = Uint32Array.from({ length: words }, () => Math.floor(random() * 2 ** 32))
  const distance = (pos: number) => query.reduce((sum, word, i) => sum + popcount(word ^ codes[pos * words + i]), 0)
  const distances = Array.from({ length: count }, (_, pos) => distance(pos))

  it.each([1, 50, 9999, 20_000])('finds the closest %i', (k) => {
    const found = [...scanBits(codes, query, k, () => true)]
    expect(new Set(found).size).toBe(Math.min(k, count))
    const sorted = [...distances].sort((a, b) => a - b).slice(0, k)
    expect(found.map((pos) => distances[pos]).sort((a, b) => a - b)).toEqual(sorted)
  })

  it('considers only what `keep` allows', () => {
    const found = [...scanBits(codes, query, 100, (pos) => pos % 1000 === 7)]
    expect(found.sort((a, b) => a - b)).toEqual([7, 1007, 2007, 3007, 4007, 5007, 6007, 7007, 8007, 9007])
  })

  it('finds nothing among nothing', () => {
    expect(scanBits(new Uint32Array(0), query, 5, () => true)).toHaveLength(0)
  })
})
