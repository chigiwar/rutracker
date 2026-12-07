import { createContext, memo, type CSSProperties, type ReactNode, useContext, useMemo, useState } from 'react'
import { INDEX_TAGS } from '../shared/bbcode.ts'
import { useI18n } from './i18n.ts'

export type BBNode = string | BBElement
export type BBElement = { tag: string; param: string; children: BBNode[] }

// Limits for hostile input. Tags beyond them are dropped and their content is kept.
const MAX_DEPTH = 40
const MAX_ELEMENTS = 20_000

const BLOCK = new Set(['spoiler', 'list', '*', 'quote', 'code', 'pre', 'align', 'center', 'left', 'right', 'table', 'tr', 'li', 'box', 'hr'])
const KNOWN = new Set([...INDEX_TAGS, ...BLOCK])
// Says nothing to the reader when its other half is missing, which is common. Others stay text: a lone
// [Video], [SUB], [SP] or [left] is a label, not a tag.
const LAYOUT = new Set(['font', 'size', 'color', 'align', 'center', 'box'])
const VOID = new Set(['hr', 'br'])

// A parameter has no quotes inside quotes and no brackets otherwise, so every match attempt stops soon.
const TAG = /\[(\/?)([a-z]{1,7}|\*)(?:=("[^"\n]*"|[^[\]\n]*))?\]/gi
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** The dump keeps descriptions HTML-escaped. */
const decode = (s: string) =>
  s.replace(ENTITY, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()]
    const code = dec ? Number(dec) : parseInt(hex!, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

type Token = { start: number; end: number; tag: string; closing: boolean; param: string
  /** Index of its closing or opening tag. */
  partner?: number
  /** For an opening tag that becomes an element: index of the token where the element ends. */
  until?: number }

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  for (const m of source.matchAll(TAG)) {
    const tag = m[2].toLowerCase()
    if (!KNOWN.has(tag)) continue
    tokens.push({ start: m.index, end: m.index + m[0].length, tag, closing: m[1] === '/', param: decode(m[3] ?? '').replace(/^"|"$/g, '').trim() })
  }
  return tokens
}

/** Finds the closing tag of every opening one. Tags inside code get no partner, so they stay text. */
function pair(tokens: Token[]): void {
  const open = new Map<string, number[]>()
  const lastCodeEnd = tokens.findLastIndex((t) => t.tag === 'code' && t.closing)
  for (let i = 0; i < tokens.length; i++) {
    const { tag, closing } = tokens[i]
    if (tag === 'code') {
      if (closing || i > lastCodeEnd) continue
      const start = i
      while (!(tokens[i].tag === 'code' && tokens[i].closing)) i++
      tokens[start].partner = i
      tokens[i].partner = start
    } else if (!closing) {
      if (!open.has(tag)) open.set(tag, [])
      open.get(tag)!.push(i)
    } else {
      const start = open.get(tag)?.pop()
      if (start === undefined) continue
      tokens[start].partner = i
      tokens[i].partner = start
    }
  }
}

/**
 * Decides where elements end. Tags that overlap are common in the dump. A text style that would have to
 * end inside a block is dropped; in other cases, what is open inside a closed tag ends with it.
 */
function nest(tokens: Token[]): void {
  const stack: number[] = []
  const blocks: number[] = []
  const pop = (at: number) => {
    const i = stack.pop()!
    if (blocks.at(-1) === i) blocks.pop()
    if (tokens[i].until === Infinity) tokens[i].until = at
  }
  const push = (i: number) => {
    stack.push(i)
    if (BLOCK.has(tokens[i].tag)) blocks.push(i)
    tokens[i].until = Infinity // not known yet
  }
  for (let i = 0; i < tokens.length; i++) {
    const { tag, closing, partner } = tokens[i]
    if (VOID.has(tag)) continue
    if (tag === '*') {
      const block = blocks.at(-1)
      if (closing || block === undefined || (tokens[block].tag !== 'list' && tokens[block].tag !== '*')) continue
      while (stack.at(-1) !== block) pop(i)
      if (tokens[block].tag === '*') pop(i)
      push(i)
    } else if (partner === undefined) continue
    else if (!closing) push(i)
    else if (tokens[partner].until === Infinity) {
      if (!BLOCK.has(tag) && blocks.length > 0 && blocks.at(-1)! > partner) tokens[partner].until = undefined
      else {
        while (stack.at(-1) !== partner) pop(i)
        pop(i)
      }
    }
  }
}

/** Takes linear time and no recursion, whatever the input. */
export function parseBBCode(input: string): BBNode[] {
  const source = input.replaceAll('\r\n', '\n')
  const tokens = tokenize(source)
  pair(tokens)
  nest(tokens)

  type Frame = { tag: string; until: number; children: BBNode[] }
  const root: BBNode[] = []
  const stack: Frame[] = [{ tag: '', until: Infinity, children: root }]
  let depth = 0
  let elements = 0
  let atBlockEdge = true // the line break next to a block is part of its markup

  const addText = (raw: string) => {
    if (!raw) return
    const { tag, children } = stack.at(-1)!
    let text = decode(raw)
    if (atBlockEdge) text = text.replace(/^[ \t]*\n/, '')
    if (tag !== 'code' && tag !== 'pre') text = text.replace(/\n{3,}/g, '\n\n')
    atBlockEdge = false
    if (typeof children.at(-1) === 'string') children[children.length - 1] += text
    else if (text) children.push(text)
  }
  const add = (token: Token): BBElement | null => {
    if (elements >= MAX_ELEMENTS || depth >= MAX_DEPTH) return null
    elements++
    const element = { tag: token.tag, param: token.param, children: [] }
    stack.at(-1)!.children.push(element)
    return element
  }
  const close = () => {
    const { tag, children } = stack.pop()!
    if (tag) depth--
    if (!BLOCK.has(tag)) return
    const last = children.at(-1)
    if (typeof last === 'string' && last.endsWith('\n')) children[children.length - 1] = last.slice(0, -1)
    atBlockEdge = true
  }

  let pos = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    addText(source.slice(pos, token.start))
    pos = token.end
    while (stack.at(-1)!.until === i) close()
    const { tag, closing } = token
    if (stack.at(-1)!.tag === 'code') addText(source.slice(token.start, token.end))
    else if (tag === 'br' && !closing) addText('\n')
    else if (tag === 'hr' && !closing) {
      add(token)
      atBlockEdge = true
    } else if (token.until !== undefined) {
      const element = add(token)
      if (element) depth++
      stack.push({ tag: element ? tag : '', until: token.until, children: element?.children ?? stack.at(-1)!.children })
      if (element && BLOCK.has(tag)) atBlockEdge = true
    } else if (tag === '*') addText(closing ? '' : '• ')
    else if (token.partner === undefined && !LAYOUT.has(tag)) addText(source.slice(token.start, token.end))
  }
  addText(source.slice(pos))
  return root
}

/** The address if it is http(s), otherwise null. Topic links in descriptions can be relative. */
export function safeUrl(value: string): string | null {
  const url = /^\w+\.php\b/.test(value) ? `https://rutracker.org/forum/${value}` : value
  if (!/^https?:\/\//i.test(url)) return null
  return URL.canParse(url) ? new URL(url).href : null
}

const innerText = (element: BBElement) => element.children.filter((c) => typeof c === 'string').join('').trim()

export function countImages(nodes: BBNode[]): number {
  let count = 0
  for (const node of nodes) {
    if (typeof node === 'string') continue
    count += node.tag === 'img' ? (safeUrl(innerText(node)) ? 1 : 0) : countImages(node.children)
  }
  return count
}

const Options = createContext<{ loadImages: boolean; onCopyLink(url: string): void }>({ loadImages: false, onCopyLink() {} })

function Picture({ url, side }: { url: string; side: string }) {
  const { t } = useI18n()
  const { loadImages } = useContext(Options)
  const [asked, setAsked] = useState(false)
  const [failed, setFailed] = useState(false)
  const className = side === 'left' || side === 'right' ? `bb-${side}` : undefined
  if ((asked || loadImages) && !failed) {
    return <img className={className} src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  }
  const load = (e: React.MouseEvent) => {
    e.stopPropagation() // the picture can be inside a link
    setFailed(false)
    setAsked(true)
  }
  return (
    <button type="button" className={`bb-picture ${className ?? ''}`} title={`${t('loadImage')}\n${url}`} onClick={load}>
      {failed ? t('imageFailed') : t('image')} <span>{new URL(url).hostname}</span>
    </button>
  )
}

function Link({ url, children }: { url: string; children: ReactNode }) {
  const { onCopyLink } = useContext(Options)
  return (
    <span
      role="link" tabIndex={0} className="bb-link" title={url}
      onClick={() => onCopyLink(url)}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onCopyLink(url)}
    >
      {children}
    </span>
  )
}

function Spoiler({ title, nodes }: { title: string; nodes: BBNode[] }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title || t('spoiler')}</summary>
      {open && <div>{render(nodes)}</div>}
    </details>
  )
}

function renderElement(element: BBElement): ReactNode {
  const { tag, param, children } = element
  const inside = () => render(children)
  switch (tag) {
    case 'b': return <strong>{inside()}</strong>
    case 'i': return <em>{inside()}</em>
    case 'u': return <u>{inside()}</u>
    case 's': return <s>{inside()}</s>
    case 'size': return /^\d{1,3}$/.test(param) ? <span style={{ fontSize: `${Math.min(15, Math.max(11, Number(param)))}px` }}>{inside()}</span> : inside()
    case 'color': return /^(#[\da-f]{3}|#[\da-f]{6}|[a-z]{3,20})$/i.test(param) ? <span className="bb-color" style={{ '--c': param } as CSSProperties}>{inside()}</span> : inside()
    case 'youtube':
    case 'url': {
      const url = safeUrl(param || innerText(element))
      return url ? <Link url={url}>{inside()}</Link> : inside()
    }
    case 'img': {
      const url = safeUrl(innerText(element))
      return url ? <Picture url={url} side={param.toLowerCase()} /> : inside()
    }
    case 'spoiler': return <Spoiler title={param} nodes={children} />
    case 'list': return param ? <ol>{inside()}</ol> : <ul>{inside()}</ul>
    case '*': return <li>{inside()}</li>
    case 'quote': return <blockquote>{param && <cite>{param}</cite>}{inside()}</blockquote>
    case 'code':
    case 'pre': return <pre>{inside()}</pre>
    case 'align': return /^(center|right)$/i.test(param) ? <div style={{ textAlign: param.toLowerCase() as 'center' | 'right' }}>{inside()}</div> : <div>{inside()}</div>
    case 'center':
    case 'right': return <div style={{ textAlign: tag }}>{inside()}</div>
    case 'left':
    case 'table':
    case 'tr': return <div>{inside()}</div>
    case 'td':
    case 'th': return <>{inside()} </>
    case 'li': return <div>• {inside()}</div>
    case 'sub': return <sub>{inside()}</sub>
    case 'sup': return <sup>{inside()}</sup>
    case 'box': return <div className="bb-box">{inside()}</div>
    case 'hr': return <hr />
    default: return inside()
  }
}

const Element = memo(function Element({ element }: { element: BBElement }) {
  return renderElement(element)
})

const render = (nodes: BBNode[]): ReactNode => nodes.map((node, i) => (typeof node === 'string' ? node : <Element key={i} element={node} />))

type Props = { source: string | BBNode[]; loadImages?: boolean; onCopyLink(url: string): void }

/** Untrusted BBCode as React elements. Give it a `key` per text: it remembers loaded images and open spoilers. */
export function BBCode({ source, loadImages = false, onCopyLink }: Props) {
  const nodes = useMemo(() => (typeof source === 'string' ? parseBBCode(source) : source), [source])
  const options = useMemo(() => ({ loadImages, onCopyLink }), [loadImages, onCopyLink])
  return (
    <Options value={options}>
      <div className="bb">{render(nodes)}</div>
    </Options>
  )
}
