import { describe, expect, it } from 'vitest'
import { nameKey, stemText, stemWord, stripBbcode, tokenize } from '../src/core/text'

describe('stemText', () => {
  it('stems Russian and English words', () => {
    expect(stemText('Ключи')).toBe(stemText('ключ'))
    expect(stemText('movies')).toBe(stemText('movie'))
  })
  it('folds ё to е', () => {
    expect(stemText('Ёлка')).toBe(stemText('елка'))
  })
  it('equals tokenize + stemWord', () => {
    const s = 'Ёлки [2005, Триллер] Movies x264 привет-world'
    expect(stemText(s)).toBe(tokenize(s).map(stemWord).join(' '))
  })
  it('leaves digit-bearing and mixed-script words unstemmed', () => {
    expect(stemWord('x264')).toBe('x264')
    expect(stemWord('movies2')).toBe('movies2')
    expect(stemWord('фильмыfilms')).toBe('фильмыfilms')
  })
  it('matches decomposed й and ё with precomposed', () => {
    expect(tokenize('Кои\u0306 Е\u0308лка')).toEqual(['кой', 'елка'])
    expect(stemText('ёлка')).toBe(stemText('е\u0308лка'))
  })
  it('handles empty input', () => {
    expect(stemText('')).toBe('')
    expect(tokenize('  ,. ')).toEqual([])
  })
})

describe('stripBbcode', () => {
  it('keeps text and drops bare and tagged URLs', () => {
    const out = stripBbcode('[b]Год[/b]: 2005 [img]http://x/y.png[/img]')
    expect(tokenize(out)).toEqual(['год', '2005'])
  })
  it('keeps link text, drops the attribute', () => {
    expect(tokenize(stripBbcode('[url=http://x]Текст[/url]'))).toEqual(['текст'])
    expect(tokenize(stripBbcode('[color=red]a[/color][size=12]b[/size]'))).toEqual(['a', 'b'])
  })
  it('does not glue words across tags', () => {
    expect(tokenize(stripBbcode('one[b]two[/b]three[*]four'))).toEqual(['one', 'two', 'three', 'four'])
  })
  it('is case-insensitive on tag names', () => {
    expect(tokenize(stripBbcode('[B]a[/B] [QUOTE="Имя"]b[/QUOTE]'))).toEqual(['a', 'b'])
  })
  it('keeps bracketed text that is not a known tag', () => {
    expect(tokenize(stripBbcode('[2005, Триллер] [Ёлка]'))).toEqual(['2005', 'триллер', 'елка'])
  })
  it('drops https URLs up to whitespace or bracket', () => {
    expect(tokenize(stripBbcode('see https://a.b/c?d=1 now http://x[b]z[/b]'))).toEqual(['see', 'now', 'z'])
  })
  it('keeps bracketed text starting with a tag-like word', () => {
    expect(tokenize(stripBbcode('[Left 4 Dead] [I Love You] [Code Geass] [Video 2005]'))).toEqual([
      'left', '4', 'dead', 'i', 'love', 'you', 'code', 'geass', 'video', '2005'
    ])
  })
  it('handles unterminated tags', () => {
    expect(tokenize(stripBbcode('a [b b'))).toEqual(['a', 'b', 'b'])
  })
  it('is linear on pathological input', () => {
    for (const unit of ['[', '[url=', '[b', 'http://']) {
      const s = unit.repeat(Math.ceil(1_000_000 / unit.length))
      const t = performance.now()
      stripBbcode(s)
      expect(performance.now() - t).toBeLessThan(500)
    }
  })
})

describe('nameKey', () => {
  it('lowercases, folds ё, strips leading punctuation', () => {
    expect(nameKey('[Ёлка] Два')).toBe('елка] два')
  })
  it('truncates to 24 characters', () => {
    expect(nameKey('a'.repeat(50))).toBe('a'.repeat(24))
  })
})
