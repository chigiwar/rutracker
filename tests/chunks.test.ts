import { describe, expect, it } from 'vitest'
import { chunkDescription, MAX_CHUNK, MAX_CHUNKS, passage } from '../src/core/semantic/chunks.ts'

const sentences = (count: number) => Array.from({ length: count }, (_, i) => `Предложение номер ${i} рассказывает о приключениях героя.`)

describe('chunkDescription', () => {
  it.each([
    ['colon after the tag', '[b]Жанр[/b]: драма\n[b]Описание[/b]: Герой живёт один день.\n[b]Видео[/b]: XviD, 720x400'],
    ['colon inside the tag', '[b]Жанр:[/b] драма\n[b]Описание:[/b] Герой живёт один день.\n[b]Видео:[/b] XviD, 720x400']
  ])('takes the genre and the plot, not the technical fields: %s', (_, content) => {
    const chunks = chunkDescription(content)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toContain('драма')
    expect(chunks[0]).toContain('Герой живёт один день.')
    expect(chunks[0]).not.toContain('XviD')
  })

  it('knows English headings', () => {
    const chunks = chunkDescription('[b]Genre[/b]: Drama\n[b]Description[/b]: A man relives one day.\n[b]Video[/b]: XviD')
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toContain('Drama')
    expect(chunks[0]).toContain('A man relives one day.')
    expect(chunks[0]).not.toContain('XviD')
  })

  it('ends the plot at a spoiler', () => {
    expect(chunkDescription('[b]Описание[/b]: Сюжет книги.\n[spoiler="MediaInfo"]Bitrate 320[/spoiler]')).toEqual(['Сюжет книги.'])
  })

  it('takes one chunk of the beginning when there is no plot', () => {
    const chunks = chunkDescription(`[b]Исполнитель[/b] [url=http://a.b/c]Группа[/url] http://x.y/z.jpg ${'слово '.repeat(1000)}`)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].length).toBeLessThanOrEqual(MAX_CHUNK)
    expect(chunks[0]).toMatch(/^Исполнитель Группа слово/)
    expect(chunks[0]).not.toMatch(/http|\[/)
  })

  it('cuts a long plot between words, with an overlap, losing no sentence', () => {
    const all = sentences(55)
    const plot = all.join(' ')
    const chunks = chunkDescription(`[b]Описание[/b]: ${plot}`)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX_CHUNK)
      expect(` ${plot} `).toContain(` ${chunk} `)
    }
    for (const sentence of all) expect(chunks.some((c) => c.includes(sentence))).toBe(true)
    for (let i = 1; i < chunks.length; i++) {
      const start = plot.indexOf(chunks[i])
      expect(start).toBeLessThan(plot.indexOf(chunks[i - 1]) + chunks[i - 1].length)
    }
  })

  it.each([['one word', 'я'.repeat(5000)], ['a huge plot', sentences(2000).join(' ')]])('limits the number and size of chunks: %s', (_, plot) => {
    const chunks = chunkDescription(`[b]Описание[/b]: ${plot}`)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.length).toBeLessThanOrEqual(MAX_CHUNKS)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(MAX_CHUNK)
  })

  it('decodes HTML entities', () => {
    expect(chunkDescription('[b]Описание[/b]: Том &amp; Джерри &#22823;')).toEqual(['Том & Джерри 大'])
  })

  it.each(['', '  \n ', '[img]http://x/y.jpg[/img]'])('gives nothing for %j', (content) => {
    expect(chunkDescription(content)).toEqual([])
  })
})

it('puts the title before a chunk', () => {
  expect(passage('Название', 'Сюжет')).toBe('Название\nСюжет')
})
