/**
 * BBCode tags that are not indexed as words. Descriptions must not show them as text either, so the
 * renderer knows all of these. Releases already in a database keep the index made with an earlier list.
 */
export const INDEX_TAGS = [
  'b', 'i', 'u', 's', 'url', 'img', 'quote', 'code', 'list', '*', 'size', 'color', 'font',
  'align', 'center', 'left', 'right', 'spoiler', 'hr', 'br', 'table', 'tr', 'td', 'th',
  'youtube', 'email', 'hide', 'sp', 'pre', 'sub', 'sup', 'post', 'attach', 'video', 'li'
]

const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** The dump keeps descriptions HTML-escaped. */
export const decodeEntities = (s: string) =>
  s.replace(ENTITY, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()]
    const code = dec ? Number(dec) : parseInt(hex!, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })
