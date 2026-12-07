import { SaxesParser } from 'saxes'
import type { FileNode, ParsedRelease } from '../shared/types.ts'

// Characters XML 1.0 forbids; the dump's descriptions occasionally contain them.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g

function num(value: string | undefined, what: string, required: boolean): number {
  if (value === undefined) {
    if (required) throw new Error(`record has no ${what}`)
    return 0
  }
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`record has a bad ${what}: ${value}`)
  return n
}

/** Parses one raw record (as yielded by `splitRecords`) into a release. Throws on malformed XML or missing id, hash or forum. */
export function parseRecord(raw: Buffer): ParsedRelease {
  const parser = new SaxesParser()
  let id = 0, unixts = 0, size = 0, trackerId = 0, forumId = 0
  let hash = '', hasForum = false
  let title = '', forumName = '', content = ''
  let deleted = false
  const files: FileNode[] = []
  const stack: string[] = []
  const dirs: FileNode[] = [] // open <dir> elements, innermost last
  let text: 'title' | 'forum' | 'content' | null = null

  const addNode = (node: FileNode) => (dirs.length ? dirs[dirs.length - 1].children! : files).push(node)

  parser.on('error', (e) => {
    throw e
  })
  parser.on('opentag', (tag) => {
    const a = tag.attributes as Record<string, string>
    const depth = stack.length
    stack.push(tag.name)
    if (depth === 0) {
      if (tag.name !== 'torrent') throw new Error(`unexpected root <${tag.name}>`)
      id = num(a.id, 'id', true)
      unixts = num(a.unixts, 'unixts', false)
      size = num(a.size, 'size', false)
      return
    }
    if (depth !== 1 && tag.name !== 'file' && tag.name !== 'dir') return
    switch (tag.name) {
      case 'torrent':
        hash = a.hash ?? ''
        trackerId = num(a.tracker_id, 'tracker_id', false)
        break
      case 'forum':
        forumId = num(a.id, 'forum id', true)
        hasForum = true
        text = 'forum'
        break
      case 'title': text = 'title'; break
      case 'content': text = 'content'; break
      case 'del': deleted = true; break
      case 'dir': {
        const node: FileNode = { name: a.name ?? '', size: 0, children: [] }
        addNode(node)
        dirs.push(node)
        break
      }
      case 'file':
        addNode({ name: a.name ?? '', size: num(a.size, 'file size', false) })
        break
    }
  })
  const onText = (t: string) => {
    if (text === 'title') title += t
    else if (text === 'forum') forumName += t
    else if (text === 'content') content += t
  }
  parser.on('text', onText)
  parser.on('cdata', onText)
  parser.on('closetag', (tag) => {
    stack.pop()
    text = null
    if (tag.name === 'dir') {
      const dir = dirs.pop()!
      dir.size = dir.children!.reduce((sum, c) => sum + c.size, 0)
    }
  })

  const xml = raw.toString('utf8')
  parser.write(xml.replace(ILLEGAL, '')).close()

  if (!hash) throw new Error('record has no hash')
  if (!hasForum) throw new Error('record has no forum')
  return { id, title, unixts, size, hash, trackerId, forumId, forumName, deleted, content, files }
}
