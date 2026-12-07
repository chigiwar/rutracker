/**
 * BBCode tags that are not indexed as words. Descriptions must not show them as text either, so the
 * renderer knows all of these. Releases already in a database keep the index made with an earlier list.
 */
export const INDEX_TAGS = [
  'b', 'i', 'u', 's', 'url', 'img', 'quote', 'code', 'list', '*', 'size', 'color', 'font',
  'align', 'center', 'left', 'right', 'spoiler', 'hr', 'br', 'table', 'tr', 'td', 'th',
  'youtube', 'email', 'hide', 'sp', 'pre', 'sub', 'sup', 'post', 'attach', 'video', 'li'
]
