import { decodeEntities } from '../../shared/bbcode.ts'
import { stripBbcode } from '../text.ts'

export const MAX_EXCERPT = 500
const MAX_GENRE = 100
// Tags and links take up much of a description, so more is read than is kept.
const BEGINNING = 8000

// `[b]Name[/b]:` and `[b]Name:[/b]`. The name starts with no space: otherwise a long run of spaces would take hours.
const HEADING = /\[b\]\s*([^\s[\]:][^[\]\n:]{1,39}?)\s*(?::\s*\[\/b\]|\[\/b\]\s*:)/gi
const SPOILER = /\[spoiler/i
const PLOT = new Set([
  'описание', 'краткое описание', 'описание фильма', 'сюжет', 'о фильме', 'аннотация', 'содержание', 'краткое содержание', 'об игре', 'о книге',
  'description', 'plot', 'about', 'overview'
])
const GENRE = new Set(['жанр', 'жанр или тематика', 'genre'])

const clean = (bbcode: string) => decodeEntities(stripBbcode(bbcode)).replace(/\s+/g, ' ').trim()

/** The first `max` characters, up to the end of a word if there is one. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text
  const space = text.lastIndexOf(' ', max)
  if (space > 0) return text.slice(0, space)
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max) // do not split a surrogate pair
}

/** Plain text that tells what a release is about: genre and plot, or else how the description begins. */
export function excerpt(content: string): string {
  const headings = [...content.matchAll(HEADING)].map((m) => ({ name: m[1].toLowerCase(), start: m.index, end: m.index + m[0].length }))
  const field = (names: Set<string>) => {
    for (const [i, { name, end }] of headings.entries()) {
      if (!names.has(name)) continue
      const text = clean(content.slice(end, headings[i + 1]?.start).split(SPOILER, 1)[0].slice(0, BEGINNING))
      if (text) return text
    }
    return ''
  }
  const plot = field(PLOT)
  if (!plot) return shorten(clean(content.slice(0, BEGINNING)), MAX_EXCERPT)
  return shorten(`${shorten(field(GENRE), MAX_GENRE)} ${plot}`.trim(), MAX_EXCERPT)
}

/** What the model reads for a release. The end of the forum name says much about music and books. */
export const passage = (title: string, forum: string, content: string): string =>
  [title, forum.split(' - ').slice(-2).join(' - '), excerpt(content)].filter(Boolean).join('\n')
