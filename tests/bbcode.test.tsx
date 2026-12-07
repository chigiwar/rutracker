import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BBCode, countImages, parseBBCode, safeUrl } from '../src/renderer/bbcode.tsx'
import { INDEX_TAGS } from '../src/shared/bbcode.ts'

const html = (source: string) => renderToStaticMarkup(<BBCode source={source} onCopyLink={() => {}} />)
const text = (source: string) => html(source).replace(/<[^>]*>/g, '')
const depth = (source: string) => {
  let max = 0, now = 0
  for (const [tag] of html(source).matchAll(/<\/?[a-z]+/g)) max = Math.max(max, (now += tag[1] === '/' ? -1 : 1))
  return max
}

describe('BBCode', () => {
  it('renders text styles', () => {
    expect(html('[b]a[/b][i]b[/i][u]c[/u][s]d[/s]')).toMatch(/<strong>a<\/strong><em>b<\/em><u>c<\/u><s>d<\/s>/)
    expect(html('[B]a[/b]')).toContain('<strong>a</strong>')
  })

  it('renders colours and sizes, within limits', () => {
    expect(html('[color=red]a[/color]')).toContain('--c:red')
    expect(html('[color=#00f]a[/color]')).toContain('--c:#00f')
    expect(html('[color="url(http://x/)"]a[/color]')).not.toContain('url(')
    expect(html('[size=14]a[/size]')).toContain('font-size:14px')
    expect(html('[size=900]a[/size]')).toContain('font-size:15px')
    expect(html('[size=1]a[/size]')).toContain('font-size:11px')
    expect(html('[size=x]a[/size]')).not.toContain('font-size')
  })

  it('renders lists, quotes and code', () => {
    expect(html('[list]\n[*]a\n[*][b]b[/b]\n[/list]')).toMatch(/<ul><li>a\s*<\/li><li><strong>b<\/strong>\s*<\/li><\/ul>/)
    expect(html('[list=1][*]a[/list]')).toContain('<ol><li>a</li></ol>')
    expect(html('[quote="Автор"]a[/quote]')).toMatch(/<blockquote><cite>Автор<\/cite>a<\/blockquote>/)
    expect(html('[code][b]x[/b][/code]')).toMatch(/<pre><code>\[b\]x\[\/b\]<\/code><\/pre>|<pre>\[b\]x\[\/b\]<\/pre>/)
  })

  it('keeps a spoiler closed, with its title', () => {
    const out = html('[spoiler="Кадры"]secret[/spoiler]')
    expect(out).toContain('<summary>Кадры</summary>')
    expect(out).not.toContain('secret')
    expect(html('[spoiler="Sheffield [Japan]"]x[/spoiler]')).toContain('<summary>Sheffield [Japan]</summary>')
    expect(parseBBCode('[spoiler]secret[/spoiler]')).toEqual([{ tag: 'spoiler', param: '', children: ['secret'] }])
  })

  it('shows links with their address, never as an href', () => {
    const out = html('[url=http://example.com/a?b=1&amp;c=2]site[/url]')
    expect(out).toContain('title="http://example.com/a?b=1&amp;c=2"')
    expect(out).not.toContain('href')
    expect(html('[url]https://example.com/[/url]')).toContain('title="https://example.com/"')
    expect(html('[url=viewtopic.php?t=20345]x[/url]')).toContain('title="https://rutracker.org/forum/viewtopic.php?t=20345"')
  })

  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'magnet:?xt=1', '//host/x', 'http://', ''])(
    'rejects the address %j', (url) => {
      expect(safeUrl(url)).toBeNull()
      expect(html(`[url=${url}]x[/url]`)).not.toContain('role="link"')
      expect(html(`[img]${url}[/img]`)).not.toMatch(/<img|<button/)
    }
  )

  it('shows images as buttons until asked to load them', () => {
    const source = '[img=right]http://a.example/1.jpg[/img][spoiler][url=http://b.example][img]http://a.example/2.jpg[/img][/url][/spoiler]'
    expect(html(source)).not.toContain('<img')
    expect(html(source)).toContain('a.example')
    expect(countImages(parseBBCode(source))).toBe(2)
    expect(renderToStaticMarkup(<BBCode source={source} onCopyLink={() => {}} loadImages />)).toContain('<img')
  })

  it.each(['[foo]a[/foo]', '[b]a', 'a[/b]', '[b a]x', '[', ']', '[]', '[i Want Magic #04]', '[b=[b=[b='])('leaves %j as text', (source) => {
    expect(text(source)).toBe(source)
  })

  it.each(INDEX_TAGS.filter((tag) => tag !== 'code'))('knows [%s], which the search index leaves out', (tag) => {
    expect(text(`a[${tag}]b[/${tag}]c`)).not.toMatch(/[[\]]/)
  })

  it('renders alignment, tables and other rare tags simply', () => {
    expect(html('[center]a[/center]')).toContain('<div style="text-align:center">a</div>')
    expect(html('[right]a[/right]')).toContain('<div style="text-align:right">a</div>')
    expect(html('H[sub]2[/sub]O x[sup]2[/sup]')).toContain('H<sub>2</sub>O x<sup>2</sup>')
    expect(html('[table]\n[tr][td]a[/td][td]b[/td][/tr]\n[tr][th]c[/th][/tr]\n[/table]')).toContain('<div><div>a b </div><div>c </div></div>')
    expect(html('[youtube]https://youtu.be/x[/youtube]')).toContain('title="https://youtu.be/x"')
    expect(text('a[/center]')).toBe('a')
  })

  // All of these are in the dump.
  it.each(['5000Kbps [Video]', 'x - 1[SUB].avi', '[TV] + [SP]', 'piano [right], piano [left]', 'GunPower [TD]V-47'])('leaves the label in %j', (source) => {
    expect(text(source)).toBe(source)
  })

  it('closes what is open inside a closed tag', () => {
    expect(html('[b]a[i]b[/b]c')).toContain('<strong>a[i]b</strong>c')
  })

  it('copes with overlapping tags, which are common in the dump', () => {
    expect(html('[b]a[i]b[/b]c[/i]d')).toContain('<strong>a<em>b</em></strong>cd')
    expect(parseBBCode('[b][spoiler="x"][/b]a[/spoiler]b')).toEqual([{ tag: 'spoiler', param: 'x', children: ['a'] }, 'b'])
    expect(parseBBCode('[spoiler][align=center]a[/spoiler]b[/align]c')).toEqual([
      { tag: 'spoiler', param: '', children: [{ tag: 'align', param: 'center', children: ['a'] }] }, 'bc'
    ])
    expect(html('[list][b][*]a[*]c[/b][/list]')).toContain('<li>a</li><li>c</li></ul>')
    expect(text('[*]a [font=serif1][size=15]b[/color][/size][color=red]')).toBe('• a b')
    expect(text('[code][*][font=x][hr][br][/code]')).toBe('[*][font=x][hr][br]')
  })

  it('decodes entities once and never makes markup of them', () => {
    expect(text('R&amp;B &#1084; &quot;x&quot; &amp;lt;')).toBe('R&amp;B м &quot;x&quot; &amp;lt;')
    expect(html('&lt;img src=x onerror=alert(1)&gt;<script>')).toContain('&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;')
    expect(text('&#1114112; &#0;')).toBe('&amp;#1114112; &amp;#0;')
  })

  it('survives hostile input', () => {
    const n = 100_000
    const started = performance.now()
    expect(depth('[b]'.repeat(n) + 'x' + '[/b]'.repeat(n))).toBeLessThan(60)
    expect(text('[b]'.repeat(n) + 'x' + '[/b]'.repeat(n))).toBe('x')
    expect(text('[b]'.repeat(n))).toBe('[b]'.repeat(n))
    for (const part of ['[', '[b=', '[b="', '[b=""', '[code]', '[/b]', '[b][i]x[/b]', '[b][quote][/b]x[/quote]', '[b][i][/b][/i]', '[b][spoiler]', '[list][*]', '[url=http://x]', '[img]', '\n', '&', '[quote]x[/quote]']) {
      html(part.repeat(n))
      countImages(parseBBCode(part.repeat(n)))
    }
    expect(performance.now() - started).toBeLessThan(10_000)
  }, 20_000)
})
