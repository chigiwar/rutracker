import { describe, expect, it } from 'vitest'
import { excerpt, MAX_EXCERPT, passage } from '../src/core/semantic/passage.ts'

describe('excerpt', () => {
  it.each([
    ['colon after the tag', '[b]Жанр[/b]: драма\n[b]Описание[/b]: Герой живёт один день.\n[b]Видео[/b]: XviD, 720x400'],
    ['colon inside the tag', '[b]Жанр:[/b] драма\n[b]Описание:[/b] Герой живёт один день.\n[b]Видео:[/b] XviD, 720x400']
  ])('is the genre and the plot, without technical fields: %s', (_, content) => {
    expect(excerpt(content)).toBe('драма Герой живёт один день.')
  })

  it('knows English headings', () => {
    expect(excerpt('[b]Genre[/b]: Drama\n[b]Description[/b]: A man relives one day.\n[b]Video[/b]: XviD')).toBe('Drama A man relives one day.')
  })

  it('ends the plot at a spoiler', () => {
    expect(excerpt('[b]Описание[/b]: Сюжет книги.\n[spoiler="MediaInfo"]Bitrate 320[/spoiler]')).toBe('Сюжет книги.')
  })

  it('is the beginning when there is no plot', () => {
    const text = excerpt(`[b]Исполнитель[/b] [url=http://a.b/c]Группа[/url] http://x.y/z.jpg ${'слово '.repeat(1000)}`)
    expect(text).toMatch(/^Исполнитель Группа слово/)
    expect(text).not.toMatch(/http|\[/)
    expect(text.length).toBeLessThanOrEqual(MAX_EXCERPT)
  })

  it('takes the beginning when the plot is empty', () => {
    expect(excerpt('Группа\n[b]Описание[/b]:\n[b]Видео[/b]: XviD')).toContain('Группа')
  })

  it('ends a long plot after a whole word', () => {
    const plot = Array.from({ length: 300 }, (_, i) => `слово${i}`).join(' ')
    const text = excerpt(`[b]Описание[/b]: ${plot}`)
    expect(text.length).toBeGreaterThan(MAX_EXCERPT - 20)
    expect(text.length).toBeLessThanOrEqual(MAX_EXCERPT)
    expect(`${plot} `.startsWith(`${text} `)).toBe(true)
  })

  it('cuts a huge word, but not a surrogate pair', () => {
    const text = excerpt(`[b]Описание[/b]: я${'😀'.repeat(3000)}`)
    expect(text.length).toBeGreaterThan(MAX_EXCERPT - 20)
    expect(text.length).toBeLessThanOrEqual(MAX_EXCERPT)
    expect(text.isWellFormed()).toBe(true)
  })

  it('decodes HTML entities', () => {
    expect(excerpt('[b]Описание[/b]: Том &amp; Джерри &#22823;')).toBe('Том & Джерри 大')
  })

  it.each(['', '  \n ', '[img]http://x/y.jpg[/img]'])('is empty for %j', (content) => {
    expect(excerpt(content)).toBe('')
  })
})

describe('passage', () => {
  it('has the title, the end of the forum name and the excerpt', () => {
    expect(passage('Название', 'Музыка - Рок - Арт-рок (lossless)', '[b]Описание[/b]: Альбом.')).toBe('Название\nРок - Арт-рок (lossless)\nАльбом.')
  })

  it('has no empty lines', () => {
    expect(passage('Название', 'Форум', '')).toBe('Название\nФорум')
  })
})

describe('hostile descriptions', () => {
  it.each([
    ['spaces after a tag', '[b]' + ' '.repeat(200_000) + 'x'],
    ['spaces in many tags', ('[b]' + ' '.repeat(1000) + 'x').repeat(200)],
    ['tags that never end', '[b]'.repeat(70_000)],
    ['brackets', '['.repeat(200_000)]
  ])('take no long time: %s', (_, content) => {
    const started = performance.now()
    excerpt(content)
    excerpt(`[b]Описание[/b]: ${content}`)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
