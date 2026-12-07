import { describe, expect, it } from 'vitest'
import { buildMagnet } from '../src/core/magnet'

const hash = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'

describe('buildMagnet', () => {
  it('uses bt.t-ru.org for tracker 1', () => {
    expect(buildMagnet({ hash, title: 'x', trackerId: 1 })).toBe(
      `magnet:?xt=urn:btih:${hash}&dn=x&tr=http%3A%2F%2Fbt.t-ru.org%2Fann%3Fmagnet`
    )
  })
  it('numbers the other trackers', () => {
    expect(buildMagnet({ hash, title: 'x', trackerId: 3 })).toContain('&tr=http%3A%2F%2Fbt3.t-ru.org%2Fann%3Fmagnet')
  })
  it('has no tr for tracker 0', () => {
    expect(buildMagnet({ hash, title: 'x', trackerId: 0 })).toBe(`magnet:?xt=urn:btih:${hash}&dn=x`)
  })
  it('encodes the title', () => {
    const title = 'Ключ & замок = 100% #1 / Key+'
    const magnet = buildMagnet({ hash, title, trackerId: 0 })
    expect(magnet).toContain(`&dn=${encodeURIComponent(title)}`)
    expect(new URL(magnet).searchParams.get('dn')).toBe(title)
  })
  it('accepts a title with half a surrogate pair', () => {
    expect(buildMagnet({ hash, title: 'a\ud83d', trackerId: 0 })).toContain('&dn=a%EF%BF%BD')
  })
})
