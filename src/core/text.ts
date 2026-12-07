import { newStemmer } from 'snowball-stemmers'

// Every import worker has its own cache, so this is paid several times over.
const CACHE_LIMIT = 200_000
// Longest tag we will look at; a '[' with no ']' within this many characters is plain text.
const MAX_TAG_LENGTH = 300

const KNOWN_TAGS = new Set([
  'b', 'i', 'u', 's', 'url', 'img', 'quote', 'code', 'list', '*', 'size', 'color', 'font',
  'align', 'center', 'left', 'right', 'spoiler', 'hr', 'br', 'table', 'tr', 'td', 'th',
  'youtube', 'email', 'hide', 'sp', 'pre', 'sub', 'sup', 'post', 'attach', 'video', 'li'
])

const isTagNameChar = (c: number): boolean =>
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 42 || c === 95

const isSpace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || c === 160

/** Length of the known BBCode tag starting at `i` (s[i] === '['), or 0 if it is not one. */
function tagLengthAt(s: string, i: number): number {
  let p = i + 1
  if (s.charCodeAt(p) === 47) p++ // '/'
  const nameStart = p
  while (p < s.length && p - nameStart < 16 && isTagNameChar(s.charCodeAt(p))) p++
  if (p === nameStart) return 0
  if (!KNOWN_TAGS.has(s.slice(nameStart, p).toLowerCase())) return 0
  const limit = Math.min(s.length, i + MAX_TAG_LENGTH)
  const c = s.charCodeAt(p)
  if (c !== 93 && c !== 61) return 0 // only ']' or '=' may follow the name, so [Left 4 Dead] stays text
  // Attributes run to the next ']'; a '[' first means this was not a tag.
  for (; p < limit; p++) {
    const ch = s.charCodeAt(p)
    if (ch === 93) return p + 1 - i
    if (ch === 91) return 0
  }
  return 0
}

/** True if a bare http(s):// URL starts at `i`. */
function urlAt(s: string, i: number): boolean {
  const c = s.charCodeAt(i)
  if (c !== 104 && c !== 72) return false
  const head = s.slice(i, i + 8).toLowerCase()
  return head.startsWith('http://') || head.startsWith('https://')
}

/**
 * Removes known BBCode tags (with their attributes) and bare URLs, replacing each with a
 * space so neighbouring words stay separate. Single linear pass.
 */
export function stripBbcode(s: string): string {
  const parts: string[] = []
  let from = 0
  let i = 0
  const n = s.length
  while (i < n) {
    const c = s.charCodeAt(i)
    let skip = 0
    if (c === 91) {
      skip = tagLengthAt(s, i)
    } else if (c === 104 || c === 72) {
      if (urlAt(s, i)) {
        let p = i + 7
        while (p < n) {
          const ch = s.charCodeAt(p)
          if (isSpace(ch) || ch === 91) break
          p++
        }
        skip = p - i
      }
    }
    if (skip > 0) {
      if (i > from) parts.push(s.slice(from, i))
      parts.push(' ')
      i += skip
      from = i
    } else {
      i++
    }
  }
  if (from === 0) return s
  if (from < n) parts.push(s.slice(from))
  return parts.join('')
}

const WORD = /[\p{L}\p{N}]+/gu

/** Lowercased words with ё folded to е. */
export function tokenize(s: string): string[] {
  const out: string[] = []
  const folded = s.normalize('NFC').toLowerCase().replaceAll('ё', 'е')
  WORD.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = WORD.exec(folded)) !== null) out.push(m[0])
  return out
}

const russian = newStemmer('russian')
const english = newStemmer('english')
const CYRILLIC = /^[Ѐ-ӿ]+$/
const LATIN = /^[a-z]+$/
const cache = new Map<string, string>()

/** Stem of an already tokenized word. Mixed-script words and words with digits are unchanged. */
export function stemWord(w: string): string {
  const hit = cache.get(w)
  if (hit !== undefined) return hit
  let stem = w
  if (CYRILLIC.test(w)) stem = russian.stem(w)
  else if (LATIN.test(w)) stem = english.stem(w)
  if (cache.size >= CACHE_LIMIT) cache.clear()
  cache.set(w, stem)
  return stem
}

export function stemText(s: string): string {
  return tokenize(s).map(stemWord).join(' ')
}

/** Sort key for name order: first 24 characters, lowercase, ё folded, leading symbols removed. */
export function nameKey(title: string): string {
  let key = title.normalize('NFC').toLowerCase().replaceAll('ё', 'е').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 24)
  const last = key.charCodeAt(key.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) key = key.slice(0, -1) // do not split a surrogate pair
  return key
}
