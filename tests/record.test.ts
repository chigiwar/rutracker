import { describe, expect, it } from 'vitest'
import { parseRecord } from '../src/core/record'
import { releaseXml } from './fixtures/make'

const parse = (xml: string) => parseRecord(Buffer.from(xml.replace(/\n$/, '')))

describe('parseRecord', () => {
  it('parses a single-file release', () => {
    const r = parse(`<torrent id="270507" registred_at="2007.06.09 13:04:00" unixts="1181379840" size="5503647744">
 <title>[УДАЛЕНО] Ключ от всех дверей</title>
 <torrent hash="FCE9059E6BDADCB8990CE20B3E5D091486D4392F" tracker_id="0"/>
 <forum id="313">Кино, Видео и ТВ - HD Video</forum>
 <del/>
 <content>[b]Год[/b]: 2005

line two</content>
 <file size="5503647744" name="movie.mkv"/>
</torrent>`)
    expect(r).toEqual({
      id: 270507, title: '[УДАЛЕНО] Ключ от всех дверей', unixts: 1181379840, size: 5503647744,
      hash: 'FCE9059E6BDADCB8990CE20B3E5D091486D4392F', trackerId: 0, forumId: 313,
      forumName: 'Кино, Видео и ТВ - HD Video', deleted: true, content: '[b]Год[/b]: 2005\n\nline two',
      files: [{ name: 'movie.mkv', size: 5503647744 }]
    })
  })

  it('parses a nested dir with summed sizes', () => {
    const r = parse(`<torrent id="5" unixts="1" size="60">
 <title>T</title>
 <torrent hash="AB" tracker_id="2"/>
 <forum id="9">F</forum>
 <content>c</content>
 <dir name="Album">
  <file size="10" name="a.flac"/>
  <dir name="CD2">
   <file size="20" name="b.flac"/>
   <file size="30" name="c.flac"/>
  </dir>
 </dir>
</torrent>`)
    expect(r.deleted).toBe(false)
    expect(r.files).toEqual([
      { name: 'Album', size: 60, children: [
        { name: 'a.flac', size: 10 },
        { name: 'CD2', size: 50, children: [{ name: 'b.flac', size: 20 }, { name: 'c.flac', size: 30 }] }
      ] }
    ])
  })

  it('reads a CDATA forum and title', () => {
    const r = parse(releaseXml({}).replace('<forum id="7">Cat - Forum</forum>', '<forum id="7"><![CDATA[Music & Co - Rock]]></forum>')
      .replace('<title>Title</title>', '<title><![CDATA[A <b> title]]></title>'))
    expect(r.forumName).toBe('Music & Co - Rock')
    expect(r.title).toBe('A <b> title')
  })

  it('decodes entities', () => {
    const r = parse(releaseXml({ title: 'Tom & "Jerry" <1>', forumName: 'A &amp; B' }))
    expect(r.title).toBe('Tom & "Jerry" <1>')
    expect(r.forumName).toBe('A &amp; B')
  })

  it('does not let the inner <torrent hash> overwrite outer attributes', () => {
    const r = parse(releaseXml({ id: 42, size: 777, hash: 'B'.repeat(40) }).replace('<torrent hash=', '<torrent id="1" size="1" unixts="2" hash='))
    expect(r).toMatchObject({ id: 42, size: 777, unixts: 1181379840, hash: 'B'.repeat(40) })
  })

  it('does not leak <old> text into the title', () => {
    const r = parse(releaseXml({ title: 'New' }).replace('</torrent>', ' <old hash="CC" time="x" unixts="3">Old title</old>\n <dup p="90" id="9">Dup title</dup>\n</torrent>'))
    expect(r.title).toBe('New')
    expect(r.content).toBe('body')
  })

  it('tolerates XML-illegal control characters in a description', () => {
    const r = parse(releaseXml({ content: 'a\u0001b\u0008c😀' }))
    expect(r.content).toBe('abc😀')
  })

  it('throws on malformed XML', () => {
    expect(() => parse('<torrent id="1"><title>x</torrent>')).toThrow()
  })

  it.each([
    ['id', (x: string) => x.replace('id="1"', '')],
    ['hash', (x: string) => x.replace(/ hash="A+"/, '')],
    ['forum', (x: string) => x.replace(/ <forum.*<\/forum>\n/, '')]
  ])('throws on a missing %s', (_n, mutate) => {
    expect(() => parse(mutate(releaseXml({})))).toThrow()
  })
})
