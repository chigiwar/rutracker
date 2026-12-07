import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { xzAsync } from 'node-liblzma'
import type { FileNode, ParsedRelease } from '../../src/shared/types'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`

function fileXml(n: FileNode, indent: string): string {
  if (!n.children) return `${indent}<file size="${n.size}" name="${esc(n.name)}"/>\n`
  const inner = n.children.map((c) => fileXml(c, indent + ' ')).join('')
  return `${indent}<dir name="${esc(n.name)}">\n${inner}${indent}</dir>\n`
}

/** One record in the dump layout: starts at column 0, children indented by one space. */
export function releaseXml(p: Partial<ParsedRelease> = {}): string {
  const r: ParsedRelease = {
    id: 1, title: 'Title', unixts: 1181379840, size: 1000, hash: 'A'.repeat(40), trackerId: 1,
    forumId: 7, forumName: 'Cat - Forum', deleted: false, content: 'body', files: [], ...p
  }
  return (
    `<torrent id="${r.id}" registred_at="2007.06.09 13:04:00" unixts="${r.unixts}" size="${r.size}">\n` +
    ` <title>${esc(r.title)}</title>\n` +
    ` <torrent hash="${r.hash}" tracker_id="${r.trackerId}"/>\n` +
    ` <forum id="${r.forumId}">${esc(r.forumName)}</forum>\n` +
    (r.deleted ? ' <del/>\n' : '') +
    ` <content>${cdata(r.content)}</content>\n` +
    r.files.map((f) => fileXml(f, ' ')).join('') +
    `</torrent>\n`
  )
}

export function dumpXml(records: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<torrents>\n${records.join('')}</torrents>\n`
}

/** Writes the dump as `.xml.xz` in a fresh temp directory and returns its path. */
export async function dumpXz(records: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rutracker-test-'))
  const path = join(dir, 'dump.xml.xz')
  await writeFile(path, await xzAsync(Buffer.from(dumpXml(records))))
  return path
}
