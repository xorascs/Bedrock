// Public site of a vault (Obsidian Publish analogue): published notes rendered to HTML on the server.
import MarkdownIt from 'markdown-it'
import type { StateCore, StateInline, Token } from 'markdown-it'
import footnote from 'markdown-it-footnote'
import { checkSitePassword } from '../../shared/sitePassword.ts'
import { sameText } from './auth.ts'
import { linkResolver, markdownLinks, outgoing, parseWikiLink, splitFrontmatter, type WikiLink } from './notes.ts'

export type SiteSettings = {
  enabled?: boolean
  title?: string
  includeFolders?: string[]
  excludeFolders?: string[]
  /** The site password as shared/sitePassword.ts stores it (PBKDF2, or SHA-256 hex from before); none: open. */
  password?: string
  noindex?: boolean
  homepage?: string
  theme?: 'light' | 'dark' | 'auto'
  /** The site's language (its own words: search, contents, backlinks, login). */
  lang?: 'ru' | 'en'
}

const WORDS = {
  ru: { search: 'Поиск', theme: 'Тема', outline: 'Оглавление', backlinks: 'Ссылки на эту страницу', graph: 'Связи', wrong: 'Неверный пароль', password: 'Пароль', enter: 'Войти' },
  en: { search: 'Search', theme: 'Theme', outline: 'On this page', backlinks: 'Links to this page', graph: 'Connections', wrong: 'Wrong password', password: 'Password', enter: 'Sign in' },
}
const words = (s: SiteSettings) => WORDS[s.lang === 'en' ? 'en' : 'ru']

export type SiteInput = {
  base: string // "/site/<vault>"
  settings: SiteSettings
  notes: { path: string; text: string; updated?: number }[]
  attachments: Map<string, string> // path -> sha256
}

type Page = { path: string; slug: string; url: string; title: string; props: Record<string, unknown>; body: string; updated?: number }
type Env = { page: Page; depth: number; headings: { level: number; text: string; id: string }[]; ids: Set<string> }

const folderOf = (f: string) => {
  const s = f.trim().replace(/^\/+|\/+$/g, '')
  return s ? `${s}/` : ''
}
const inFolder = (path: string, folders: string[] | undefined) => (folders ?? []).some((f) => path.startsWith(folderOf(f)))

/** `publish: true/false` decides; otherwise an included folder that is not excluded. */
export function isPublished(path: string, props: Record<string, unknown>, s: SiteSettings): boolean {
  if (props.publish === true || props.publish === false) return props.publish
  return inFolder(path, s.includeFolders) && !inFolder(path, s.excludeFolders)
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
export const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
const titleOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
const pathUrl = (base: string, s: string) => `${base}/${s.split('/').map(encodeURIComponent).join('/')}`
const ext = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase()
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']
const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', css: 'text/css; charset=utf-8',
}

/** Text without Markdown syntax, for search and descriptions. */
const plain = (body: string) =>
  body
    .replace(/(^|[ \t])\^[\w-]+[ \t]*$/gm, '') // block ids
    .replace(/!?\[\[([^\]|\n]*\|)?([^\]\n]*)\]\]/g, '$2')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/[#*_>`~=|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The part of a note under one heading or the block marked `^id` (the whole note when it isn't found). */
export function section(body: string, heading: string): string {
  if (heading.startsWith('^')) return block(body, heading.slice(1)) ?? body
  if (!heading) return body
  const lines = body.split('\n')
  const level = (l: string) => /^(#{1,6})\s/.exec(l)?.[1].length ?? 0
  const start = lines.findIndex((l) => level(l) && slug(l.replace(/^#+\s+/, '')) === slug(heading))
  if (start < 0) return body
  const end = lines.findIndex((l, i) => i > start && level(l) && level(l) <= level(lines[start]))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

/** The paragraph (or list item) ending with `^id`; a `^id` on a line of its own marks the block above it. */
function block(body: string, id: string): string | null {
  const lines = body.split('\n')
  const marker = new RegExp(`(^|\\s)\\^${id.replace(/[^\w-]/g, '')}\\s*$`)
  let at = lines.findIndex((l) => marker.test(l))
  if (at < 0) return null
  if (/^\s*\^[\w-]+\s*$/.test(lines[at])) at-- // the marker line belongs to the block above
  if (/^\s*([-*+]|\d+[.)])\s/.test(lines[at] ?? '')) return (lines[at] ?? '').replace(marker, '').replace(/^\s*([-*+]|\d+[.)])\s+/, '')
  let start = at
  while (start > 0 && lines[start - 1].trim()) start--
  return lines.slice(start, at + 1).join('\n').replace(marker, '')
}

/**
 * Everything the site shows, built once from the vault (when it changes, the vault object builds a new one).
 * Pages render on first request and stay cached in memory.
 */
export class Site {
  readonly settings: SiteSettings
  readonly base: string
  /** Attachments a visitor may download: those published notes link to or embed. */
  readonly files = new Map<string, string>() // hash -> path
  readonly css: string | undefined
  private pages = new Map<string, Page>() // slug -> page
  private byPath = new Map<string, Page>()
  private backlinks = new Map<string, Page[]>()
  private links = new Map<string, Page[]>() // published pages a page links to
  private attachments: Map<string, string>
  private resolve: (target: string) => string | undefined
  private md: InstanceType<typeof MarkdownIt>
  private rendered = new Map<string, string>()
  private nav = ''

  constructor(input: SiteInput) {
    this.settings = input.settings
    this.base = input.base
    this.attachments = input.attachments
    this.css = input.attachments.get('publish.css')
    this.resolve = linkResolver([...input.notes.map((n) => n.path), ...input.attachments.keys()])
    const texts = new Map<string, string>()
    for (const n of input.notes) {
      const { props, body } = splitFrontmatter(n.text)
      if (!isPublished(n.path, props, this.settings)) continue
      const permalink = typeof props.permalink === 'string' ? props.permalink.replace(/^\/+|\/+$/g, '') : ''
      const s = permalink || n.path.replace(/\.md$/i, '')
      if (this.pages.has(s)) continue
      const page: Page = { path: n.path, slug: s, url: pathUrl(this.base, s), title: titleOf(n.path), props, body: body.replace(/%%[\s\S]*?%%/g, ''), updated: n.updated }
      this.pages.set(s, page)
      this.byPath.set(n.path, page)
      texts.set(n.path, n.text)
    }
    for (const page of this.byPath.values()) {
      const text = texts.get(page.path)!
      for (const target of outgoing(text, this.resolve)) {
        const to = this.byPath.get(target)
        if (to && to !== page) {
          this.backlinks.set(target, [...(this.backlinks.get(target) ?? []), page])
          this.links.set(page.path, [...(this.links.get(page.path) ?? []), to])
        }
        const hash = this.attachments.get(target)
        if (hash) this.files.set(hash, target)
      }
      const image = this.imageOf(page)
      if (image) this.files.set(image.hash, image.path)
    }
    this.md = this.markdown()
    this.nav = this.navTree()
  }

  get count() {
    return this.pages.size
  }

  private fileUrl = (hash: string) => `${this.base}/file/${hash}`

  /** The attachment named by the `image` or `cover` property. */
  private imageOf(page: Page): { path: string; hash: string } | null {
    const v = page.props.image ?? page.props.cover
    if (typeof v !== 'string' || /^https?:/.test(v)) return null
    const path = this.resolve(v.replace(/^!?\[\[|\]\]$/g, '').split('|')[0])
    const hash = path && this.attachments.get(path)
    return path && hash ? { path, hash } : null
  }

  private markdown(): InstanceType<typeof MarkdownIt> {
    const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(footnote)
    // Math: $…$ and $$…$$ stay TeX in the page; the page's script typesets them (KaTeX) only where they occur.
    md.inline.ruler.before('escape', 'math', (state: StateInline, silent: boolean) => {
      const m = /^\$\$([\s\S]+?)\$\$|^\$(?=\S)([^$\n]*?\S)\$(?!\d)/.exec(state.src.slice(state.pos, state.posMax))
      if (!m) return false
      if (!silent) {
        const t = state.push('math', '', 0)
        t.content = m[1] ?? m[2]
        t.markup = m[1] !== undefined ? '$$' : '$'
      }
      state.pos += m[0].length
      return true
    })
    md.renderer.rules.math = (tokens, i) => (tokens[i].markup === '$$' ? `<span class="math math-display">${esc(tokens[i].content)}</span>` : `<span class="math">${esc(tokens[i].content)}</span>`)
    // ```mermaid: drawn by the page's script; other code keeps its language class for highlighting
    const fence = md.renderer.rules.fence!
    md.renderer.rules.fence = (tokens, i, o, e, self) => (tokens[i].info.trim() === 'mermaid' ? `<pre class="mermaid">${esc(tokens[i].content)}</pre>` : fence(tokens, i, o, e, self))
    // Task lists: "- [ ] a", "- [x] b" (any status character) as checkboxes
    md.core.ruler.after('inline', 'tasks', (state: StateCore) => {
      const t = state.tokens
      for (let i = 2; i < t.length; i++) {
        const m = /^\[(.)\]\s/.exec(t[i].content)
        const kids = t[i].children
        if (t[i].type !== 'inline' || t[i - 1].type !== 'paragraph_open' || t[i - 2].type !== 'list_item_open' || !m || !kids?.length) continue
        t[i - 2].attrSet('class', 'task')
        if (m[1] !== ' ') t[i - 2].attrSet('data-task', m[1])
        kids[0].content = kids[0].content.slice(m[0].length)
        const box = new state.Token('html_inline', '', 0)
        box.content = `<input type="checkbox" disabled${m[1] === ' ' ? '' : ' checked'}> `
        kids.unshift(box)
      }
    })
    md.inline.ruler.before('link', 'wikilink', (state: StateInline, silent: boolean) => {
      const m = /^(!?)\[\[([^\]\n]+)\]\]/.exec(state.src.slice(state.pos, state.posMax))
      if (!m) return false
      if (!silent) state.push('wikilink', '', 0).meta = parseWikiLink(m[2], m[1] === '!')
      state.pos += m[0].length
      return true
    })
    md.renderer.rules.wikilink = (tokens, i, _o, env) => this.wikilink(tokens[i].meta as WikiLink, env as Env)
    md.inline.ruler.before('emphasis', 'highlight', (state: StateInline, silent: boolean) => {
      if (!state.src.startsWith('==', state.pos)) return false
      const end = state.src.indexOf('==', state.pos + 2)
      if (end <= state.pos + 2 || end + 2 > state.posMax) return false
      if (!silent) {
        const max = state.posMax
        state.push('mark_open', 'mark', 1)
        state.pos += 2
        state.posMax = end
        state.md.inline.tokenize(state)
        state.posMax = max
        state.push('mark_close', 'mark', -1)
      }
      state.pos = end + 2
      return true
    })
    // Callouts: "> [!type] Title" becomes a titled box.
    md.core.ruler.after('block', 'callout', (state: StateCore) => {
      const t = state.tokens
      for (let i = 0; i + 2 < t.length; i++) {
        if (t[i].type !== 'blockquote_open' || t[i + 1].type !== 'paragraph_open' || t[i + 2].type !== 'inline') continue
        const m = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*)(?:\n|$)/.exec(t[i + 2].content)
        if (!m) continue
        t[i].attrSet('class', `callout callout-${m[1].toLowerCase()}`)
        const name = esc(m[3] || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase())
        // "[!x]-" folded, "[!x]+" unfolded: a <details> box
        let close = i + 1
        for (let depth = 1; close < t.length; close++) {
          if (t[close].type === 'blockquote_open') depth++
          if (t[close].type === 'blockquote_close' && --depth === 0) break
        }
        if (m[2] && close < t.length) {
          t[i].tag = t[close].tag = 'details'
          if (m[2] === '+') t[i].attrSet('open', '')
        }
        const title = new state.Token('html_block', '', 0)
        title.content = m[2] ? `<summary class="callout-title">${name}</summary>\n` : `<div class="callout-title">${name}</div>\n`
        t[i + 2].content = t[i + 2].content.slice(m[0].length)
        if (t[i + 2].content.trim()) t.splice(i + 1, 0, title)
        else t.splice(i + 1, 3, title)
      }
    })
    // Block ids ("text ^quote", or "^quote" on its own line) mark blocks for embeds; readers don't see them
    md.core.ruler.after('inline', 'block_ids', (state: StateCore) => {
      for (const t of state.tokens) {
        const last = t.type === 'inline' ? t.children?.[t.children.length - 1] : undefined
        if (last?.type === 'text') last.content = last.content.replace(/(^|\s+)\^[\w-]+\s*$/, '')
      }
    })
    md.core.ruler.push('heading_ids', (state: StateCore) => {
      const env = state.env as Env
      state.tokens.forEach((t, i) => {
        if (t.type !== 'heading_open') return
        const text = (state.tokens[i + 1].children ?? []).map((c: Token) => (c.type === 'wikilink' ? (c.meta as WikiLink).alias || (c.meta as WikiLink).target : c.content)).join('')
        let id = slug(text) || 'h'
        while (env.ids.has(id)) id += '-1'
        env.ids.add(id)
        t.attrSet('id', id)
        env.headings.push({ level: Number(t.tag.slice(1)), text, id })
      })
    })
    // Relative links and images point into the vault: rewrite them to the site's URLs.
    for (const [rule, attr] of [['image', 'src'], ['link_open', 'href']] as const) {
      const original = md.renderer.rules[rule] ?? ((tokens, i, o, _e, self) => self.renderToken(tokens, i, o))
      md.renderer.rules[rule] = (tokens, i, o, e, self) => {
        const t = tokens[i]
        const url = t.attrGet(attr) ?? ''
        const local = markdownLinks(`[](${url})`)[0]
        if (local) {
          const path = this.resolve(local.target)
          const hash = path && this.attachments.get(path)
          const page = path && this.byPath.get(path)
          t.attrSet(attr, hash ? this.fileUrl(hash) : page ? page.url : '#')
        }
        return original(tokens, i, o, e, self)
      }
    }
    return md
  }

  private wikilink(l: WikiLink, env: Env): string {
    const name = l.alias || (l.target ? titleOf(l.target) + (l.sub ? ` › ${l.sub}` : '') : l.sub)
    if (!l.target) return l.embed ? '' : `<a href="#${esc(slug(l.sub))}">${esc(name)}</a>`
    const path = this.resolve(l.target)
    const hash = path && this.attachments.get(path)
    if (path && hash) {
      const url = this.fileUrl(hash)
      if (!l.embed) return `<a href="${url}">${esc(name)}</a>`
      const kind = ext(path)
      if (IMAGE.includes(kind)) return `<img src="${url}" alt="${esc(titleOf(path))}"${/^\d+$/.test(l.alias) ? ` width="${l.alias}"` : ''} loading="lazy">`
      if (MIME[kind]?.startsWith('audio/')) return `<audio controls src="${url}"></audio>`
      if (MIME[kind]?.startsWith('video/')) return `<video controls src="${url}"></video>`
      return `<a href="${url}">${esc(titleOf(path))}</a>`
    }
    const page = path ? this.byPath.get(path) : undefined
    if (!page) return l.embed ? '' : esc(name) // unpublished: its name only
    if (!l.embed) return `<a class="internal" href="${page.url}${l.sub ? `#${esc(slug(l.sub))}` : ''}">${esc(name)}</a>`
    if (env.depth >= 2) return `<a class="internal" href="${page.url}">${esc(name)}</a>`
    return `<div class="embed">${this.md.render(section(page.body, l.sub), { page, depth: env.depth + 1, headings: [], ids: new Set() } satisfies Env)}</div>`
  }

  private navTree(): string {
    type Folder = { folders: Map<string, Folder>; pages: Page[] }
    const root: Folder = { folders: new Map(), pages: [] }
    for (const page of [...this.byPath.values()].sort((a, b) => a.path.localeCompare(b.path))) {
      let f = root
      for (const part of page.path.split('/').slice(0, -1)) {
        if (!f.folders.has(part)) f.folders.set(part, { folders: new Map(), pages: [] })
        f = f.folders.get(part)!
      }
      f.pages.push(page)
    }
    const render = (f: Folder): string =>
      `<ul>${[...f.folders].map(([name, sub]) => `<li><details open><summary>${esc(name)}</summary>${render(sub)}</details></li>`).join('')}${f.pages
        .map((p) => `<li><a href="${p.url}">${esc(p.title)}</a></li>`)
        .join('')}</ul>`
    return render(root)
  }

  /** A page's HTML, or null when no published note has this address. */
  page(s: string): string | null {
    const cached = this.rendered.get(s)
    if (cached) return cached
    const page = this.pages.get(s)
    if (!page) return null
    const env: Env = { page, depth: 0, headings: [], ids: new Set() }
    const html = this.md.render(page.body, env)
    const outline = env.headings
      .filter((h) => h.level <= 3)
      .map((h) => `<a href="#${esc(h.id)}" style="padding-left:${(h.level - 1) * 12}px">${esc(h.text)}</a>`)
      .join('')
    const back = this.backlinks.get(page.path) ?? []
    const w = words(this.settings)
    const raw = page.props.cssclasses ?? page.props.cssclass
    const classes = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : []).map((c) => String(c).replace(/[^\w-]/g, '')).filter(Boolean)
    const graph = this.graph(page)
    const out = this.shell({
      title: page.title,
      url: page.url,
      description: typeof page.props.description === 'string' ? page.props.description : plain(page.body).slice(0, 160),
      image: this.ogImage(page),
      // the note's own "# Title" already is the page title: not twice
      main: `<article${classes.length ? ` class="${classes.join(' ')}"` : ''}>${env.headings[0]?.level === 1 && env.headings[0].text.trim() === page.title ? '' : `<h1 class="page-title">${esc(page.title)}</h1>`}${html}</article>${
        back.length ? `<section class="backlinks"><h2>${w.backlinks}</h2><ul>${back.map((b) => `<li><a class="internal" href="${b.url}">${esc(b.title)}</a></li>`).join('')}</ul></section>` : ''
      }`,
      aside: (outline ? `<h2>${w.outline}</h2>${outline}` : '') + (graph ? `<h2>${w.graph}</h2>${graph}` : ''),
    })
    this.rendered.set(s, out)
    return out
  }

  /** The page's local graph: it in the middle, the pages it links to and that link to it around (an SVG). */
  private graph(page: Page): string {
    const around = [...new Set([...(this.links.get(page.path) ?? []), ...(this.backlinks.get(page.path) ?? [])])].slice(0, 24)
    if (!around.length) return ''
    const c = 110, r = 80
    const at = around.map((p, i) => ({ p, x: c + r * Math.cos((2 * Math.PI * i) / around.length - Math.PI / 2), y: c + r * Math.sin((2 * Math.PI * i) / around.length - Math.PI / 2) }))
    const lines = at.map((a) => `<line x1="${c}" y1="${c}" x2="${a.x.toFixed(1)}" y2="${a.y.toFixed(1)}"/>`).join('')
    const dots = at.map((a) => `<a class="internal" href="${a.p.url}"><circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="5"><title>${esc(a.p.title)}</title></circle></a>`).join('')
    return `<svg class="graph" viewBox="0 0 220 220" role="img" aria-label="${esc(page.title)}">${lines}${dots}<circle class="self" cx="${c}" cy="${c}" r="7"/></svg>`
  }

  /** The start page: the homepage note, or a list of all pages. */
  home(): string {
    const home = this.byPath.get(this.settings.homepage ?? '') ?? this.byPath.get(`${this.settings.homepage}.md`)
    if (home) return this.page(home.slug)!
    return this.shell({ title: '', url: `${this.base}/`, description: '', image: '', main: `<article><h1 class="page-title">${esc(this.title)}</h1>${this.nav}</article>`, aside: '' })
  }

  private get title() {
    return this.settings.title || 'Bedrock'
  }

  private ogImage(page: Page): string {
    const v = page.props.image ?? page.props.cover
    if (typeof v === 'string' && /^https?:\/\//.test(v)) return v
    const image = this.imageOf(page)
    return image ? this.fileUrl(image.hash) : ''
  }

  private shell(p: { title: string; url: string; description: string; image: string; main: string; aside: string }): string {
    const title = p.title ? `${p.title} — ${this.title}` : this.title
    const nav = this.nav.replace(`href="${p.url}"`, `href="${p.url}" aria-current="page"`)
    const theme = this.settings.theme ?? 'auto'
    const w = words(this.settings)
    return `<!doctype html><html lang="${this.settings.lang === 'en' ? 'en' : 'ru'}" data-theme="${esc(theme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${this.settings.noindex ? '<meta name="robots" content="noindex,nofollow">' : ''}
<meta name="description" content="${esc(p.description)}"><meta property="og:type" content="article"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(p.description)}"><meta property="og:url" content="${esc(p.url)}">${
      p.image ? `<meta property="og:image" content="${esc(p.image)}"><meta name="twitter:card" content="summary_large_image">` : ''
    }
<link rel="alternate" type="application/rss+xml" href="${this.base}/rss.xml"><style>${CSS}</style>${this.css ? `<link rel="stylesheet" href="${this.base}/publish.css">` : ''}
<script>{const t=localStorage.getItem('bedrock-theme');if(t)document.documentElement.dataset.theme=t}</script></head>
<body><header><a class="site-title" href="${this.base}/">${esc(this.title)}</a><input id="q" type="search" placeholder="${w.search}" autocomplete="off"><button id="theme" title="${w.theme}">◐</button><div id="results"></div></header>
<div class="layout"><nav>${nav}</nav><main>${p.main}</main><aside>${p.aside}</aside></div>
<script>${script(this.base)}</script></body></html>`
  }

  /** Titles, addresses and text of every page, for the search box. */
  searchJson(): string {
    return JSON.stringify([...this.pages.values()].map((p) => ({ t: p.title, u: p.url, x: plain(p.body).slice(0, 5000) })))
  }

  sitemap(origin: string): string {
    const urls = [...this.pages.values()].map((p) => `<url><loc>${esc(origin + p.url)}</loc>${p.updated ? `<lastmod>${new Date(p.updated).toISOString()}</lastmod>` : ''}</url>`)
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${esc(origin + this.base)}/</loc></url>${urls.join('')}</urlset>`
  }

  rss(origin: string): string {
    const items = [...this.pages.values()]
      .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      .slice(0, 50)
      .map((p) => {
        const description = typeof p.props.description === 'string' ? p.props.description : plain(p.body).slice(0, 300)
        const date = p.updated ? `<pubDate>${new Date(p.updated).toUTCString()}</pubDate>` : ''
        return `<item><title>${esc(p.title)}</title><link>${esc(origin + p.url)}</link><guid>${esc(origin + p.url)}</guid>${date}<description>${esc(description)}</description></item>`
      })
    return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${esc(this.title)}</title><link>${esc(origin + this.base)}/</link><description>${esc(this.title)}</description>${items.join('')}</channel></rss>`
  }

  /** Content type for an allowed attachment. */
  mime(hash: string): string {
    return MIME[ext(this.files.get(hash) ?? '')] ?? 'application/octet-stream'
  }
}

const script = (base: string) => `
const b=document.getElementById('theme'),h=document.documentElement;
b.onclick=()=>{const d=h.dataset.theme==='dark'||(h.dataset.theme==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);h.dataset.theme=d?'light':'dark';localStorage.setItem('bedrock-theme',h.dataset.theme)};
const q=document.getElementById('q'),r=document.getElementById('results');let idx;
q.oninput=async()=>{idx??=await fetch(${JSON.stringify(base + '/search.json')}).then(x=>x.json());const w=q.value.toLowerCase().split(/\\s+/).filter(Boolean);
r.replaceChildren(...(w.length?idx.filter(p=>w.every(x=>(p.t+' '+p.x).toLowerCase().includes(x))).slice(0,20):[]).map(p=>{const a=document.createElement('a');a.href=p.u;a.textContent=p.t;return a}))};
const dark=()=>h.dataset.theme==='dark'||(h.dataset.theme==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);
const CDN='https://cdn.jsdelivr.net/npm/';
const load=(src,css)=>new Promise(ok=>{if(css){const l=document.createElement('link');l.rel='stylesheet';l.href=css;document.head.append(l)}const s=document.createElement('script');s.src=src;s.onload=ok;document.head.append(s)});
if(document.querySelector('.math'))load(CDN+'katex@${KATEX}/dist/katex.min.js',CDN+'katex@${KATEX}/dist/katex.min.css').then(()=>document.querySelectorAll('.math').forEach(e=>katex.render(e.textContent,e,{displayMode:e.classList.contains('math-display'),throwOnError:false})));
if(document.querySelector('pre.mermaid'))import(CDN+'mermaid@${MERMAID}/dist/mermaid.esm.min.mjs').then(m=>{m.default.initialize({startOnLoad:false,theme:dark()?'dark':'default'});m.default.run({querySelector:'pre.mermaid'})});
if(document.querySelector('pre code[class*=language-]'))load(CDN+'@highlightjs/cdn-assets@11.10.0/highlight.min.js',CDN+'@highlightjs/cdn-assets@11.10.0/styles/'+(dark()?'github-dark':'github')+'.min.css').then(()=>hljs.highlightAll());
const cache={};let pop;
document.addEventListener('mouseover',async e=>{const a=e.target.closest&&e.target.closest('main a.internal, aside a.internal');if(!a)return;const u=a.href.split('#')[0];if(u===location.href.split('#')[0])return;cache[u]??=fetch(u).then(x=>x.text()).then(t=>new DOMParser().parseFromString(t,'text/html').querySelector('article')?.innerHTML||'');const html=await cache[u];if(!html||!a.matches(':hover'))return;pop?.remove();pop=document.createElement('div');pop.className='preview';pop.innerHTML=html;const b=a.getBoundingClientRect();pop.style.left=Math.max(8,Math.min(b.left,innerWidth-460))+'px';pop.style.top=(b.bottom+6+scrollY)+'px';document.body.append(pop)});
document.addEventListener('mouseout',e=>{if(pop&&!e.relatedTarget?.closest?.('.preview'))pop.remove()});`
// pinned to the versions the app renders with
const KATEX = '0.19.1'
const MERMAID = '12.4.1'

const CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#1e1e1e);--bg2:light-dark(#f6f6f6,#262626);--fg:light-dark(#222,#dadada);--muted:light-dark(#777,#999);--accent:light-dark(#7c3aed,#a78bfa);--border:light-dark(#e3e3e3,#363636);--mark:light-dark(#fff3a3,#6b5d00)}
[data-theme=light]{color-scheme:light}[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header{position:sticky;top:0;z-index:2;display:flex;gap:12px;align-items:center;padding:10px 20px;background:var(--bg);border-bottom:1px solid var(--border)}
.site-title{font-weight:600;color:var(--fg);margin-right:auto}#q{width:240px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg2);color:var(--fg)}
#theme{border:1px solid var(--border);background:var(--bg2);color:var(--fg);border-radius:6px;padding:4px 10px;cursor:pointer}
#results{position:absolute;right:70px;top:48px;width:320px;max-height:60vh;overflow:auto;background:var(--bg);border:1px solid var(--border);border-radius:6px;display:flex;flex-direction:column}#results:empty{display:none}#results a{padding:6px 12px}
.layout{display:grid;grid-template-columns:240px minmax(0,760px) 220px;gap:32px;justify-content:center;padding:24px 20px}
nav,aside{font-size:14px;position:sticky;top:72px;align-self:start;max-height:calc(100vh - 90px);overflow:auto}nav ul{list-style:none;padding-left:12px;margin:0}nav>ul{padding:0}
nav a{color:var(--fg)}nav a[aria-current]{color:var(--accent);font-weight:600}summary{cursor:pointer;color:var(--muted)}
aside h2{font-size:12px;text-transform:uppercase;color:var(--muted)}aside a{display:block;color:var(--muted)}
.page-title{margin-top:0}img,video{max-width:100%}mark{background:var(--mark);color:inherit}
pre,code{background:var(--bg2);border-radius:4px;font-family:ui-monospace,Consolas,monospace;font-size:.9em}pre{padding:12px;overflow:auto}code{padding:1px 4px}pre code{padding:0}
table{border-collapse:collapse}th,td{border:1px solid var(--border);padding:4px 10px}
blockquote{margin:0;padding:2px 16px;border-left:3px solid var(--border);color:var(--muted)}
.callout{border-left-color:var(--accent);background:var(--bg2);color:var(--fg);border-radius:4px;padding:8px 16px}.callout-title{font-weight:600;color:var(--accent)}
.callout-warning,.callout-caution,.callout-attention{border-left-color:#e9973f}.callout-danger,.callout-error,.callout-bug,.callout-failure{border-left-color:#e93147}.callout-tip,.callout-success,.callout-check,.callout-done{border-left-color:#08b94e}
.embed{border-left:2px solid var(--accent);padding-left:16px;margin:12px 0}.backlinks{margin-top:48px;border-top:1px solid var(--border);font-size:14px}.backlinks h2{font-size:14px;color:var(--muted)}
li.task{list-style:none;margin-left:-1.3em}li.task>p{margin:0}li.task[data-task=x],li.task[data-task=X]{color:var(--muted);text-decoration:line-through}
details.callout>summary{cursor:pointer;list-style:none}details.callout>summary::before{content:'▸ ';display:inline-block;transition:transform .15s}details.callout[open]>summary::before{transform:rotate(90deg)}
.math-display{display:block;text-align:center;margin:12px 0;overflow-x:auto}pre.mermaid{background:none;text-align:center}
.footnotes{font-size:14px;color:var(--muted);border-top:1px solid var(--border);margin-top:32px}
.graph{width:100%;max-width:220px}.graph line{stroke:var(--border);stroke-width:1.5}.graph circle{fill:var(--muted)}.graph a:hover circle{fill:var(--accent)}.graph .self{fill:var(--accent)}
.preview{position:absolute;z-index:5;width:440px;max-height:320px;overflow:auto;padding:4px 16px;background:var(--bg);border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 24px rgb(0 0 0/.18);font-size:14px}
.login{max-width:320px;margin:15vh auto;display:flex;flex-direction:column;gap:12px}.login input{padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--bg2);color:var(--fg)}
@media (max-width:1000px){.layout{grid-template-columns:minmax(0,1fr)}nav,aside{position:static;max-height:none}aside{display:none}}`

// --- HTTP: the routes under /site/<vault>/ ---

const COOKIE = 'bedrock_site'
const LOGIN_DAYS = 30
// Wrong passwords per visitor address: after LOGIN_TRIES in LOGIN_WINDOW_MS the login answers 429 until the window ends.
// shortcut: kept in the vault object's memory, so it resets when the object sleeps; enough to slow guessing a team password
const LOGIN_TRIES = 10
const LOGIN_WINDOW_MS = 10 * 60_000
const failures = new Map<string, { n: number; until: number }>()

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Login token: expiry + HMAC of it and the password hash (changing the password logs everyone out). */
const loginToken = async (secret: string, password: string, exp: number) => `${exp}.${await hmac(secret, `${exp}.${password}`)}`

async function loggedIn(req: Request, site: Site, secret: string): Promise<boolean> {
  const cookie = (req.headers.get('Cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  const exp = Number(cookie?.split('.')[0])
  if (!cookie || !(exp > Date.now())) return false
  return sameText(cookie, await loginToken(secret, site.settings.password!, exp))
}

function loginPage(site: Site, next: string, failed: boolean): Response {
  const w = words(site.settings)
  const html = `<!doctype html><html lang="${site.settings.lang === 'en' ? 'en' : 'ru'}" data-theme="${esc(site.settings.theme ?? 'auto')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(site.settings.title || 'Bedrock')}</title><style>${CSS}</style></head>
<body><form class="login" method="post" action="${site.base}/login"><h1>${esc(site.settings.title || 'Bedrock')}</h1>${failed ? `<p>${w.wrong}</p>` : ''}
<input type="hidden" name="next" value="${esc(next)}"><input type="password" name="password" placeholder="${w.password}" autofocus required><button>${w.enter}</button></form></body></html>`
  return new Response(html, { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

/**
 * Answers a request under the site (`rest`: the path after /site/<vault>). `site` is null when publishing is off.
 * `blob` reads an attachment's bytes; `secret` signs login cookies.
 */
export async function serveSite(req: Request, rest: string, site: Site | null, blob: (hash: string) => Uint8Array | null, secret: () => Promise<string>): Promise<Response> {
  if (!site) return new Response('Not found', { status: 404 })
  const url = new URL(req.url)
  const s = site.settings
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': s.password ? 'private, no-store' : 'public, max-age=60' }
  if (s.noindex) headers['X-Robots-Tag'] = 'noindex, nofollow'
  const send = (body: BodyInit, type: string, status = 200) => new Response(body, { status, headers: { ...headers, 'Content-Type': type } })

  if (rest === '') return Response.redirect(`${url.origin}${site.base}/`, 301)
  if (rest === '/robots.txt') return send(`User-agent: *\n${s.noindex ? `Disallow: ${site.base}/` : `Allow: /\nSitemap: ${url.origin}${site.base}/sitemap.xml`}\n`, 'text/plain; charset=utf-8')
  if (s.password) {
    if (rest === '/login' && req.method === 'POST') {
      const ip = req.headers.get('CF-Connecting-IP') ?? 'local'
      const now = Date.now()
      const tries = failures.get(ip)
      if (tries && tries.until > now && tries.n >= LOGIN_TRIES) return new Response('Too many attempts', { status: 429, headers: { 'Retry-After': String(Math.ceil((tries.until - now) / 1000)) } })
      const form = await req.formData().catch(() => null)
      const next = String(form?.get('next') ?? '')
      const target = next.startsWith(`${site.base}/`) ? next : `${site.base}/`
      if (!(await checkSitePassword(String(form?.get('password') ?? ''), s.password))) {
        if (failures.size > 10_000) for (const [k, v] of failures) if (v.until <= now) failures.delete(k)
        const current = tries && tries.until > now ? tries : { n: 0, until: now + LOGIN_WINDOW_MS }
        current.n++
        failures.set(ip, current)
        return loginPage(site, target, true)
      }
      failures.delete(ip)
      const exp = Date.now() + LOGIN_DAYS * 86_400_000
      const cookie = `${COOKIE}=${await loginToken(await secret(), s.password, exp)}; Path=${site.base}/; Max-Age=${LOGIN_DAYS * 86_400}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`
      return new Response(null, { status: 303, headers: { Location: target, 'Set-Cookie': cookie } })
    }
    if (!(await loggedIn(req, site, await secret()))) return loginPage(site, url.pathname, false)
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })

  if (rest === '/') return send(site.home(), 'text/html; charset=utf-8')
  if (rest === '/search.json') return send(site.searchJson(), 'application/json; charset=utf-8')
  if (rest === '/sitemap.xml') return send(site.sitemap(url.origin), 'application/xml; charset=utf-8')
  if (rest === '/rss.xml') return send(site.rss(url.origin), 'application/rss+xml; charset=utf-8')
  const hash = rest === '/publish.css' ? site.css : /^\/file\/([0-9a-f]{64})$/.exec(rest)?.[1]
  if (hash && (rest === '/publish.css' || site.files.has(hash))) {
    const bytes = blob(hash)
    if (!bytes) return new Response('Not found', { status: 404 })
    headers['Content-Security-Policy'] = 'sandbox' // an SVG opened directly must not run scripts on this origin
    if (!s.password && rest !== '/publish.css') headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    return send(bytes as Uint8Array<ArrayBuffer>, rest === '/publish.css' ? 'text/css; charset=utf-8' : site.mime(hash))
  }
  let page: string | null = null
  try {
    page = site.page(decodeURIComponent(rest.slice(1)).replace(/\/+$/, ''))
  } catch {}
  return page ? send(page, 'text/html; charset=utf-8') : send('Not found', 'text/plain; charset=utf-8', 404)
}
