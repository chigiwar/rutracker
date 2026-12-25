import { decodeEntities } from '../../shared/bbcode.ts'
import { stripBbcode } from '../text.ts'

export const MAX_CHUNK = 1000
export const OVERLAP = 100
export const MAX_CHUNKS = 8
const MAX_GENRE = 100
// Tags and links take up much of a description, so more than a chunk is needed to get one.
const BEGINNING = 8 * MAX_CHUNK

// `[b]Name[/b]:` and `[b]Name:[/b]`.
const HEADING = /\[b\]\s*([^[\]\n:]{2,40}?)\s*(?::\s*\[\/b\]|\[\/b\]\s*:)/gi
const SPOILER = /\[spoiler/i
const PLOT = new Set([
  'описание', 'краткое описание', 'описание фильма', 'сюжет', 'о фильме', 'аннотация', 'содержание', 'краткое содержание', 'об игре', 'о книге',
  'description', 'plot', 'about', 'overview'
])
const GENRE = new Set(['жанр', 'жанр или тематика', 'genre'])

/** Plain text: single spaces within lines, no empty lines. */
const clean = (bbcode: string) =>
  decodeEntities(stripBbcode(bbcode)).replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim()

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** Where to end a chunk that may reach `limit`: after a paragraph, else a sentence, else a word. */
function cutBefore(text: string, start: number, limit: number): number {
  const half = start + MAX_CHUNK / 2
  const window = text.slice(half, limit + 1)
  const paragraph = window.lastIndexOf('\n')
  if (paragraph >= 0) return half + paragraph
  const sentence = [...window.matchAll(/[.!?…]+[»")]*(?= )/g)].at(-1)
  if (sentence) return half + sentence.index + sentence[0].length
  const word = window.lastIndexOf(' ')
  if (word >= 0) return half + word
  return isLowSurrogate(text.charCodeAt(limit)) ? limit - 1 : limit
}

function cut(text: string): string[] {
  const chunks: string[] = []
  let start = 0
  while (start < text.length && chunks.length < MAX_CHUNKS) {
    const limit = start + MAX_CHUNK
    const end = limit >= text.length ? text.length : cutBefore(text, start, limit)
    const chunk = text.slice(start, end).replaceAll('\n', ' ').trim()
    if (chunk) chunks.push(chunk)
    if (end === text.length) break
    const space = text.slice(end - OVERLAP, end).search(/\s/)
    start = space < 0 ? end : end - OVERLAP + space + 1
  }
  return chunks
}

/** Plain-text chunks of the plot, or one chunk of the cleaned beginning. Empty if there is no text. */
export function chunkDescription(content: string): string[] {
  const headings = [...content.matchAll(HEADING)].map((m) => ({ name: m[1].toLowerCase(), start: m.index, end: m.index + m[0].length }))
  const field = (names: Set<string>) => {
    for (const [i, { name, end }] of headings.entries()) {
      if (!names.has(name)) continue
      const text = clean(content.slice(end, headings[i + 1]?.start).split(SPOILER, 1)[0])
      if (text) return text
    }
    return ''
  }
  const plot = field(PLOT)
  if (!plot) return cut(clean(content.slice(0, BEGINNING))).slice(0, 1)
  const genre = field(GENRE).split('\n', 1)[0].slice(0, MAX_GENRE)
  return cut(genre ? `${genre}\n${plot}` : plot)
}

/** What the model gets for a chunk. */
export const passage = (title: string, chunk: string) => `${title}\n${chunk}`
