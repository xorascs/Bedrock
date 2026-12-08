// Public site of a vault (Obsidian Publish analogue): published notes rendered to HTML on the server.
import MarkdownIt from 'markdown-it'
import type { StateCore, StateInline, Token } from 'markdown-it'
import footnote from 'markdown-it-footnote'
import { calcHtml, computeCalc } from '../../shared/calc.ts'
import { dialogueStaticHtml, parseDialogue } from '../../shared/dialogue.ts'
import { keymapHtml, parseKeymap } from '../../shared/keymap.ts'
import { checkSitePassword } from '../../shared/sitePassword.ts'
import { evalTable } from '../../shared/tableFormulas.ts'
import { sameText } from './auth.ts'
import { linkResolver, markdownLinks, noteTags, outgoing, parseWikiLink, splitFrontmatter, type WikiLink } from './notes.ts'
import { canvasPlainSummary, parseBaseImageProps, parseBasePublishFlag, parseCanvasJson, renderSiteBase, renderSiteCanvas, type SitePageRow } from './siteViews.ts'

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

const FAVICON_LINK = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0d7480"/><path d="M0 22h32v2a8 8 0 0 1-8 8H8a8 8 0 0 1-8-8v-2z" fill="#07444b"/></svg>')}">`

const WORDS = {
  ru: { search: 'Поиск', theme: 'Тема', outline: 'Оглавление', backlinks: 'Ссылки на эту страницу', graph: 'Связи', wrong: 'Неверный пароль', password: 'Пароль', enter: 'Войти' },
  en: { search: 'Search', theme: 'Theme', outline: 'On this page', backlinks: 'Links to this page', graph: 'Connections', wrong: 'Wrong password', password: 'Password', enter: 'Sign in' },
}
const words = (s: SiteSettings) => WORDS[s.lang === 'en' ? 'en' : 'ru']

export type SiteInput = {
  base: string // "/site/<vault>"
  settings: SiteSettings
  notes: { path: string; text: string; updated?: number }[]
  bases?: { path: string; text: string; updated?: number }[]
  canvases?: { path: string; text: string; updated?: number }[]
  attachments: Map<string, string> // path -> sha256
}

type Page = {
  kind: 'note' | 'base' | 'canvas'
  path: string
  slug: string
  url: string
  title: string
  props: Record<string, unknown>
  tags: string[]
  outLinks: string[]
  body: string
  updated?: number
}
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
const titleOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.(md|base|canvas)$/i, '')
const pathUrl = (base: string, s: string) => `${base}/${s.split('/').map(encodeURIComponent).join('/')}`
const ext = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase()
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']
const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/opus', weba: 'audio/webm', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', css: 'text/css; charset=utf-8',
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
  private allBases = new Map<string, string>()
  private allCanvases = new Map<string, string>()
  private resolve: (target: string) => string | undefined
  private md: InstanceType<typeof MarkdownIt>
  private rendered = new Map<string, string>()
  private nav = ''

  constructor(input: SiteInput) {
    this.settings = input.settings
    this.base = input.base
    this.attachments = input.attachments
    this.css = input.attachments.get('publish.css')
    const baseList = input.bases ?? []
    const canvasList = input.canvases ?? []
    for (const b of baseList) if (parseBasePublishFlag(b.text) !== false) this.allBases.set(b.path, b.text)
    for (const c of canvasList) if (parseCanvasJson(c.text).properties.publish !== false) this.allCanvases.set(c.path, c.text)
    this.resolve = linkResolver([
      ...input.notes.map((n) => n.path),
      ...baseList.map((b) => b.path),
      ...canvasList.map((c) => c.path),
      ...input.attachments.keys(),
    ])
    const texts = new Map<string, string>()
    for (const n of input.notes) {
      const { props, body } = splitFrontmatter(n.text)
      if (!isPublished(n.path, props, this.settings)) continue
      const permalink = typeof props.permalink === 'string' ? props.permalink.replace(/^\/+|\/+$/g, '') : ''
      const s = permalink || n.path.replace(/\.md$/i, '')
      if (this.pages.has(s)) continue
      const page: Page = {
        kind: 'note',
        path: n.path,
        slug: s,
        url: pathUrl(this.base, s),
        title: titleOf(n.path),
        props,
        tags: noteTags(n.text),
        outLinks: [],
        body: body.replace(/%%[\s\S]*?%%/g, ''),
        updated: n.updated,
      }
      this.pages.set(s, page)
      this.byPath.set(n.path, page)
      texts.set(n.path, n.text)
    }
    for (const b of baseList) {
      const pub = parseBasePublishFlag(b.text)
      if (!isPublished(b.path, pub !== undefined ? { publish: pub } : {}, this.settings)) continue
      if (this.pages.has(b.path)) continue
      const page: Page = {
        kind: 'base',
        path: b.path,
        slug: b.path,
        url: pathUrl(this.base, b.path),
        title: titleOf(b.path),
        props: {},
        tags: [],
        outLinks: [],
        body: b.text,
        updated: b.updated,
      }
      this.pages.set(b.path, page)
      this.byPath.set(b.path, page)
      this.registerBaseAttachments(b.text)
    }
    for (const c of canvasList) {
      const parsed = parseCanvasJson(c.text)
      if (!isPublished(c.path, parsed.properties, this.settings)) continue
      if (this.pages.has(c.path)) continue
      const page: Page = {
        kind: 'canvas',
        path: c.path,
        slug: c.path,
        url: pathUrl(this.base, c.path),
        title: titleOf(c.path),
        props: parsed.properties,
        tags: [],
        outLinks: [],
        body: c.text,
        updated: c.updated,
      }
      this.pages.set(c.path, page)
      this.byPath.set(c.path, page)
      this.registerCanvasAttachments(c.text)
    }
    for (const page of this.byPath.values()) {
      if (page.kind !== 'note') continue
      const text = texts.get(page.path)!
      for (const target of outgoing(text, this.resolve)) {
        page.outLinks.push(target)
        const to = this.byPath.get(target)
        if (to && to !== page) {
          this.backlinks.set(target, [...(this.backlinks.get(target) ?? []), page])
          this.links.set(page.path, [...(this.links.get(page.path) ?? []), to])
        }
        const hash = this.attachments.get(target)
        if (hash) this.files.set(hash, target)
        const embeddedCanvas = this.allCanvases.get(target)
        if (embeddedCanvas) this.registerCanvasAttachments(embeddedCanvas)
        const embeddedBase = this.allBases.get(target)
        if (embeddedBase) this.registerBaseAttachments(embeddedBase)
      }
      const image = this.imageOf(page)
      if (image) this.files.set(image.hash, image.path)
    }
    this.md = this.markdown()
    this.nav = this.navTree()
  }

  private registerBaseAttachments(yamlText: string) {
    const imgProps = parseBaseImageProps(yamlText)
    if (!imgProps.length) return
    for (const page of this.byPath.values()) {
      if (page.kind !== 'note') continue
      for (const rawKey of imgProps) {
        const key = rawKey.replace(/^note\./, '')
        const v = page.props[key]
        const s = Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : ''
        if (!s || /^https?:/i.test(s.trim())) continue
        const p = this.resolve(s.trim().replace(/^!?\[\[|\]\]$/g, '').split('|')[0])
        const hash = p && this.attachments.get(p)
        if (p && hash && IMAGE.includes(ext(p))) this.files.set(hash, p)
      }
    }
  }

  private pageSummary(page: Page): string {
    if (page.kind === 'note') return plain(page.body)
    if (page.kind === 'canvas') return plain(canvasPlainSummary(page.body))
    return ''
  }

  private registerCanvasAttachments(jsonText: string) {
    const { nodes } = parseCanvasJson(jsonText)
    for (const n of nodes) {
      if (n.type === 'file' && n.file) {
        const p = this.resolve(n.file)
        const hash = p && this.attachments.get(p)
        if (p && hash) this.files.set(hash, p)
      }
    }
  }

  private resolvePublishedImage(target: string): string | null {
    const p = this.resolve(target)
    const hash = p && this.attachments.get(p)
    if (!p || !hash || !IMAGE.includes(ext(p))) return null
    this.files.set(hash, p)
    return this.fileUrl(hash)
  }

  private renderBaseHtml(yamlText: string, fixedView?: string): string {
    const rows: SitePageRow[] = []
    for (const p of this.byPath.values()) {
      if (p.kind !== 'note') continue
      rows.push({ path: p.path, url: p.url, title: p.title, props: p.props, tags: p.tags, links: p.outLinks, updated: p.updated })
    }
    return renderSiteBase(yamlText, {
      rows,
      resolvePage: (t) => {
        const path = this.resolve(t)
        const p = path ? this.byPath.get(path) : undefined
        return p && p.kind === 'note' ? { path: p.path, url: p.url, title: p.title, props: p.props, tags: p.tags, links: p.outLinks, updated: p.updated } : undefined
      },
      resolveImage: (t) => this.resolvePublishedImage(t),
      lang: this.settings.lang === 'en' ? 'en' : 'ru',
      fixedView,
      esc,
    })
  }

  private renderCanvasHtml(jsonText: string, page?: Page): string {
    return renderSiteCanvas(jsonText, {
      resolvePage: (t) => {
        const path = this.resolve(t)
        const p = path ? this.byPath.get(path) : undefined
        return p && p.kind === 'note' ? { url: p.url, title: p.title, body: p.body } : undefined
      },
      resolveImage: (t) => this.resolvePublishedImage(t),
      renderMarkdown: (src) => this.md.render(src, { page: page ?? [...this.pages.values()][0], depth: 2, headings: [], ids: new Set() } satisfies Env),
      sectionOf: section,
      lang: this.settings.lang === 'en' ? 'en' : 'ru',
      esc,
    })
  }

  get count() {
    return this.pages.size
  }

  private fileUrl = (hash: string) => `${this.base}/file/${hash}`
  /** calc use: reads published notes only, so a page never shows numbers from a private one. */
  private publishedNoteText = (target: string): string | null => {
    const path = this.resolve(target)
    const page = path ? [...this.pages.values()].find((p) => p.kind === 'note' && p.path === path) : undefined
    return page ? page.body : null
  }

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
    // ```mermaid: drawn by the page's script; ```base: read-only server-rendered Base over published pages; ```calc: computed here
    const fence = md.renderer.rules.fence!
    md.renderer.rules.fence = (tokens, i, o, e, self) => {
      const lang = tokens[i].info.trim().toLowerCase()
      if (lang === 'mermaid') return `<pre class="mermaid">${esc(tokens[i].content)}</pre>`
      if (lang === 'base') return this.renderBaseHtml(tokens[i].content)
      if (lang === 'keymap') return `<div class="keymap-box">${keymapHtml(parseKeymap(tokens[i].content))}</div>`
      if (lang === 'dialogue') return `<div class="dialogue-box">${dialogueStaticHtml(parseDialogue(tokens[i].content), `dlg${i}`)}</div>`
      if (lang === 'calc') return `<div class="calc-block">${calcHtml(computeCalc(tokens[i].content, { resolve: this.publishedNoteText }))}</div>`
      return fence(tokens, i, o, e, self)
    }
    // Table cells "=B2 * 1.15" show their result (shared with the app); the formula stays in the title.
    // shortcut: refs read a cell's Markdown source, so "**5**" is text, not 5 (the app reads rendered text); strip inline markup if that matters.
    md.core.ruler.after('inline', 'table_formulas', (state: StateCore) => {
      const t = state.tokens
      for (let i = 0; i < t.length; i++) {
        if (t[i].type !== 'table_open') continue
        const rows: { open: Token; inline: Token }[][] = []
        for (; i < t.length && t[i].type !== 'table_close'; i++) {
          if (t[i].type === 'tr_open') rows.push([])
          else if ((t[i].type === 'th_open' || t[i].type === 'td_open') && t[i + 1]?.type === 'inline') rows.at(-1)!.push({ open: t[i], inline: t[i + 1] })
        }
        const texts = rows.map((r) => r.map((c) => c.inline.content))
        if (!texts.some((r) => r.some((x) => x.trim().startsWith('=')))) continue
        const shown = evalTable(texts)
        rows.forEach((r, ri) =>
          r.forEach((c, ci) => {
            if (shown[ri][ci] === texts[ri][ci]) return
            const text = new state.Token('text', '', 0)
            text.content = shown[ri][ci]
            c.inline.children = [text]
            c.open.attrJoin('class', 'cell-formula')
            c.open.attrSet('title', texts[ri][ci].trim())
          }),
        )
      }
    })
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
      if (MIME[kind]?.startsWith('audio/')) return `<audio controls preload="metadata" src="${url}" data-title="${esc(titleOf(path))}"></audio>`
      if (MIME[kind]?.startsWith('video/')) return `<video controls playsinline preload="metadata" src="${url}" data-title="${esc(titleOf(path))}"${kind === 'webm' ? ' data-webm="1"' : ''}></video>`
      return `<a href="${url}">${esc(titleOf(path))}</a>`
    }
    if (path && l.embed && this.allBases.has(path)) {
      if (env.depth >= 2) {
        const bp = this.byPath.get(path)
        return bp ? `<a class="internal" href="${bp.url}">${esc(name)}</a>` : esc(name)
      }
      return this.renderBaseHtml(this.allBases.get(path)!, l.sub || undefined)
    }
    if (path && l.embed && this.allCanvases.has(path)) {
      if (env.depth >= 2) {
        const cp = this.byPath.get(path)
        return cp ? `<a class="internal" href="${cp.url}">${esc(name)}</a>` : esc(name)
      }
      return this.renderCanvasHtml(this.allCanvases.get(path)!, env.page)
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
    const html =
      page.kind === 'base'
        ? this.renderBaseHtml(page.body)
        : page.kind === 'canvas'
          ? this.renderCanvasHtml(page.body, page)
          : this.md.render(page.body, env)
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
      description: typeof page.props.description === 'string' ? page.props.description : this.pageSummary(page).slice(0, 160),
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
<title>${esc(title)}</title>${FAVICON_LINK}${this.settings.noindex ? '<meta name="robots" content="noindex,nofollow">' : ''}
<meta name="description" content="${esc(p.description)}"><meta property="og:type" content="article"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(p.description)}"><meta property="og:url" content="${esc(p.url)}">${
      p.image ? `<meta property="og:image" content="${esc(p.image)}"><meta name="twitter:card" content="summary_large_image">` : ''
    }
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Onest:wght@400;500;600;700&display=swap">
<link rel="alternate" type="application/rss+xml" href="${this.base}/rss.xml"><style>${CSS}</style>${this.css ? `<link rel="stylesheet" href="${this.base}/publish.css">` : ''}
<script>{const t=localStorage.getItem('bedrock-theme');if(t)document.documentElement.dataset.theme=t}</script></head>
<body><header><a class="site-title" href="${this.base}/"><span class="brand-mark" aria-hidden="true"></span>${esc(this.title)}</a><input id="q" type="search" placeholder="${w.search}" autocomplete="off"><button id="theme" type="button" title="${w.theme}" aria-label="${w.theme}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 8l5-3"/><path d="M12 13l7-4"/><path d="M12 18l5-3"/></svg></button><div id="results"></div></header>
<div class="layout"><nav>${nav}</nav><main>${p.main}</main><aside>${p.aside}</aside></div>
<script>${script(this.base)}</script></body></html>`
  }

  /** Titles, addresses and text of every page, for the search box. */
  searchJson(): string {
    return JSON.stringify([...this.pages.values()].map((p) => ({ t: p.title, u: p.url, x: this.pageSummary(p).slice(0, 5000) })))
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
        const description = typeof p.props.description === 'string' ? p.props.description : this.pageSummary(p).slice(0, 300)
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
document.addEventListener('click',e=>{if(!r.contains(e.target)&&e.target!==q)r.replaceChildren()});
q.onkeydown=e=>{if(e.key==='Escape')r.replaceChildren()};
const dark=()=>h.dataset.theme==='dark'||(h.dataset.theme==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);
const CDN='https://cdn.jsdelivr.net/npm/';
const load=(src,css)=>new Promise(ok=>{if(css){const l=document.createElement('link');l.rel='stylesheet';l.href=css;document.head.append(l)}const s=document.createElement('script');s.src=src;s.onload=ok;document.head.append(s)});
if(document.querySelector('.math'))load(CDN+'katex@${KATEX}/dist/katex.min.js',CDN+'katex@${KATEX}/dist/katex.min.css').then(()=>document.querySelectorAll('.math').forEach(e=>katex.render(e.textContent,e,{displayMode:e.classList.contains('math-display'),throwOnError:false})));
if(document.querySelector('pre.mermaid'))import(CDN+'mermaid@${MERMAID}/dist/mermaid.esm.min.mjs').then(m=>{const d=dark();m.default.initialize({startOnLoad:false,theme:'base',themeVariables:{darkMode:d,fontSize:'18px',background:d?'#1c2a31':'#ffffff',primaryColor:d?'#173c42':'#dbeef0',primaryTextColor:d?'#e6edf0':'#1f3038',primaryBorderColor:d?'#4cc2cd':'#0d7480',secondaryColor:d?'#18242a':'#eef2f4',secondaryTextColor:d?'#e6edf0':'#1f3038',secondaryBorderColor:d?'#384a53':'#c3ced3',lineColor:d?'#9ea9ae':'#5d6b72',textColor:d?'#e6edf0':'#1f3038',edgeLabelBackground:d?'#1c2a31':'#ffffff'}});m.default.run({querySelector:'pre.mermaid'})});
if(document.querySelector('pre code[class*=language-]'))load(CDN+'@highlightjs/cdn-assets@11.10.0/highlight.min.js',CDN+'@highlightjs/cdn-assets@11.10.0/styles/'+(dark()?'github-dark':'github')+'.min.css').then(()=>hljs.highlightAll());
const fmt=s=>{if(!isFinite(s)||s<0)return'0:00';const t=Math.floor(s),m=Math.floor(t/60),c=String(t%60).padStart(2,'0');return m+':'+c};
const PLAY='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
const VOL='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const MUTE='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';
document.querySelectorAll('article audio, article video').forEach(el=>{
const isVid=el.tagName==='VIDEO',probe=isVid&&el.dataset.webm==='1';let vMode=isVid&&!probe;
el.controls=false;const box=document.createElement('div');box.className='bd-media '+(vMode?'bd-media-video':'bd-media-audio');
el.replaceWith(box);let stage;if(isVid){stage=document.createElement('div');stage.className='bd-media-stage';stage.hidden=!vMode;stage.append(el);box.append(stage)}else box.append(el);
const bar=document.createElement('div');bar.className='bd-media-bar';
const pBtn=document.createElement('button');pBtn.type='button';pBtn.className='bd-media-play';pBtn.innerHTML=PLAY;
const main=document.createElement('div');main.className='bd-media-main';
const meta=document.createElement('div');meta.className='bd-media-meta';
const tit=document.createElement('span');tit.className='bd-media-title';tit.textContent=el.dataset.title||'';
const tim=document.createElement('span');tim.className='bd-media-time';tim.textContent='0:00 / 0:00';meta.append(tit,tim);
const seek=document.createElement('div');seek.className='bd-media-seek';const rail=document.createElement('div');rail.className='bd-media-rail';const fill=document.createElement('div');fill.className='bd-media-fill';rail.append(fill);seek.append(rail);
main.append(meta,seek);
const rates=[1,1.25,1.5,2,0.75];let ri=0;const rBtn=document.createElement('button');rBtn.type='button';rBtn.className='bd-media-rate';rBtn.textContent='1×';
const mBtn=document.createElement('button');mBtn.type='button';mBtn.className='bd-media-icon';mBtn.innerHTML=VOL;
bar.append(pBtn,main,rBtn,mBtn);box.append(bar);
const sync=()=>{const d=isFinite(el.duration)&&el.duration>0?el.duration:0;fill.style.width=(d?Math.min(100,el.currentTime/d*100):0)+'%';tim.textContent=d?fmt(el.currentTime)+' / '+fmt(d):fmt(el.currentTime)};
const toggle=()=>el.paused||el.ended?el.play().catch(()=>{}):el.pause();
pBtn.onclick=toggle;if(stage)stage.onclick=toggle;
rBtn.onclick=()=>{ri=(ri+1)%rates.length;el.playbackRate=rates[ri];rBtn.textContent=rates[ri]+'×';rBtn.classList.toggle('is-on',rates[ri]!==1)};
mBtn.onclick=()=>{el.muted=!el.muted;mBtn.innerHTML=el.muted?MUTE:VOL};
seek.onclick=e=>{const d=isFinite(el.duration)&&el.duration>0?el.duration:0;if(!d)return;const rc=rail.getBoundingClientRect();el.currentTime=Math.max(0,Math.min(1,(e.clientX-rc.left)/rc.width))*d;sync()};
el.addEventListener('loadedmetadata',()=>{if(isVid){vMode=el.videoWidth>0&&el.videoHeight>0;box.className='bd-media '+(vMode?'bd-media-video':'bd-media-audio');stage.hidden=!vMode}sync()});
el.addEventListener('timeupdate',sync);el.addEventListener('durationchange',sync);
el.addEventListener('play',()=>{pBtn.innerHTML=PAUSE});el.addEventListener('pause',()=>{pBtn.innerHTML=PLAY});el.addEventListener('ended',()=>{pBtn.innerHTML=PLAY;sync()});
});
const cache={};let pop;
document.addEventListener('mouseover',async e=>{const a=e.target.closest&&e.target.closest('main a.internal, aside a.internal');if(!a)return;const u=a.href.split('#')[0];if(u===location.href.split('#')[0])return;cache[u]??=fetch(u).then(x=>x.text()).then(t=>new DOMParser().parseFromString(t,'text/html').querySelector('article')?.innerHTML||'');const html=await cache[u];if(!html||!a.matches(':hover'))return;pop?.remove();pop=document.createElement('div');pop.className='preview';pop.innerHTML=html;const b=a.getBoundingClientRect();pop.style.left=Math.max(8,Math.min(b.left,innerWidth-460))+'px';pop.style.top=(b.bottom+6+scrollY)+'px';document.body.append(pop)});
document.addEventListener('mouseout',e=>{if(pop&&!e.relatedTarget?.closest?.('.preview'))pop.remove()});
document.querySelectorAll('.site-base').forEach(box=>{box.querySelectorAll('[data-sb-tab]').forEach(btn=>{btn.onclick=()=>{const k=btn.dataset.sbTab;box.querySelectorAll('[data-sb-tab]').forEach(x=>x.classList.toggle('is-on',x.dataset.sbTab===k));box.querySelectorAll('[data-sb-panel]').forEach(p=>{p.hidden=p.dataset.sbPanel!==k})}})});
document.querySelectorAll('.site-canvas').forEach(box=>{const vp=box.querySelector('.sc-viewport'),st=box.querySelector('.sc-stage');if(!vp||!st)return;const bw=+box.dataset.w||600,bh=+box.dataset.h||400;let s=1,x=0,y=0;const apply=()=>{st.style.transform='translate('+x+'px,'+y+'px) scale('+s+')'};const fit=()=>{const r=vp.getBoundingClientRect();s=Math.min(1,Math.max(0.2,Math.min((r.width-16)/bw,(r.height-16)/bh)));x=Math.max(8,(r.width-bw*s)/2);y=Math.max(8,(r.height-bh*s)/2);apply()};fit();box.querySelectorAll('[data-sc]').forEach(btn=>{btn.onclick=()=>{const a=btn.dataset.sc;if(a==='fit')return fit();s=Math.min(2.5,Math.max(0.2,s*(a==='in'?1.2:1/1.2)));apply()}});let drag=null;vp.onpointerdown=e=>{if(e.target.closest('a,button'))return;drag={x:e.clientX-x,y:e.clientY-y};vp.setPointerCapture(e.pointerId)};vp.onpointermove=e=>{if(!drag)return;x=e.clientX-drag.x;y=e.clientY-drag.y;apply()};vp.onpointerup=()=>{drag=null}});`
// pinned to the versions the app renders with
const KATEX = '0.19.1'
const MERMAID = '12.4.1'

const CSS = `:root{color-scheme:light dark;--font:'Onest','Segoe UI',system-ui,-apple-system,sans-serif;--mono:'JetBrains Mono',Consolas,ui-monospace,monospace;--r-sm:8px;--r-md:12px;--r-lg:20px;--ease:cubic-bezier(.2,.8,.2,1);--bg:light-dark(#f7f9fa,#131d22);--bg-side:light-dark(#eef2f4,#18242a);--bg-soft:light-dark(#e3e9ec,#22323a);--surface:light-dark(#ffffff,#1c2a31);--fg:light-dark(#1f3038,#e6edf0);--muted:light-dark(#5d6b72,#9ea9ae);--faint:light-dark(#8a979d,#75838a);--border:light-dark(#d9e1e5,#2a3a42);--border-strong:light-dark(#c3ced3,#384a53);--accent:light-dark(#0d7480,#4cc2cd);--accent-ink:light-dark(#ffffff,#0d1a1e);--accent-soft:light-dark(#dbeef0,#173c42);--accent-text:light-dark(#0b6670,#6fd2db);--danger:light-dark(#c43245,#c93448);--danger-text:light-dark(#b8293b,#ef7484);--danger-soft:color-mix(in srgb,var(--danger) 14%,var(--surface));--code-bg:light-dark(#eaf0f2,#1a2930);--mark:light-dark(#fbefb0,#5c4f12);--shadow:light-dark(0 1px 2px rgb(31 48 56/.06),0 1px 2px rgb(0 0 0/.3)),light-dark(0 8px 24px rgb(31 48 56/.08),0 8px 24px rgb(0 0 0/.28));--shadow-lg:light-dark(0 2px 6px rgb(31 48 56/.08),0 2px 6px rgb(0 0 0/.35)),light-dark(0 24px 60px rgb(31 48 56/.18),0 24px 60px rgb(0 0 0/.45))}
[data-theme=light]{color-scheme:light}[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 var(--font);-webkit-font-smoothing:antialiased}
a{color:var(--accent-text);text-decoration:none;transition:color .14s var(--ease)}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
header{position:sticky;top:0;z-index:20;display:flex;gap:10px;align-items:center;padding:10px 24px;background:color-mix(in srgb,var(--bg-side) 88%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--border)}
.site-title{display:inline-flex;align-items:center;gap:9px;font-weight:600;font-size:15px;letter-spacing:-.01em;color:var(--fg);margin-right:auto}.site-title:hover{text-decoration:none;color:var(--accent-text)}
.brand-mark{width:14px;height:14px;border-radius:4px;background:var(--accent);flex:none}
#q{width:240px;padding:7px 11px;font:13.5px var(--font);border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);color:var(--fg);transition:border-color .14s var(--ease)}#q:hover{border-color:var(--border-strong)}#q:focus{outline:none;border-color:var(--accent)}
#theme{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;padding:0;border:1px solid var(--border);background:var(--surface);color:var(--muted);border-radius:var(--r-sm);cursor:pointer;transition:background-color .14s var(--ease),color .14s var(--ease),border-color .14s var(--ease)}#theme:hover{background:var(--bg-soft);color:var(--fg);border-color:var(--border-strong)}
#results{position:absolute;right:68px;top:52px;width:340px;max-height:60vh;overflow:auto;padding:6px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);box-shadow:var(--shadow-lg);display:flex;flex-direction:column;gap:2px}#results:empty{display:none}#results a{padding:7px 10px;border-radius:var(--r-sm);color:var(--fg);font-size:14px}#results a:hover{background:var(--bg-soft);color:var(--accent-text);text-decoration:none}
.layout{display:grid;grid-template-columns:240px minmax(0,760px) 220px;gap:36px;justify-content:center;padding:32px 24px 18vh}
nav,aside{font-size:14px;position:sticky;top:76px;align-self:start;max-height:calc(100vh - 96px);overflow:auto}
nav ul{list-style:none;padding-left:12px;margin:2px 0}nav>ul{padding:0}
nav a{display:block;padding:4px 9px;border-radius:var(--r-sm);color:var(--muted);transition:background-color .14s var(--ease),color .14s var(--ease)}nav a:hover{background:var(--bg-soft);color:var(--fg);text-decoration:none}
nav a[aria-current]{background:var(--accent-soft);color:var(--accent-text);font-weight:500}
nav summary{display:flex;align-items:center;gap:5px;list-style:none;cursor:pointer;padding:4px 6px;border-radius:var(--r-sm);color:var(--fg);font-weight:500}nav summary::-webkit-details-marker{display:none}
nav summary::before{content:'';width:12px;height:12px;flex:none;background:var(--faint);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E") center/contain no-repeat;transition:transform .15s var(--ease)}
nav details[open]>summary::before{transform:rotate(90deg)}
aside h2{font-size:11.5px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--faint);margin:16px 0 8px}aside h2:first-child{margin-top:0}
aside a{display:block;padding:3px 6px;border-radius:6px;color:var(--muted);font-size:13.5px}aside a:hover{background:var(--bg-soft);color:var(--fg);text-decoration:none}
.page-title{margin-top:0;font-size:2em;letter-spacing:-.025em;line-height:1.2}
article h1,article h2,article h3{letter-spacing:-.015em;line-height:1.3}
img,video{max-width:100%;border-radius:var(--r-md)}mark{background:var(--mark);color:inherit;border-radius:3px;padding:0 2px}
pre,code{background:var(--code-bg);border-radius:var(--r-sm);font-family:var(--mono);font-size:.88em}pre{padding:14px 16px;border:1px solid var(--border);overflow:auto}code{padding:1px 5px;border-radius:5px}pre code{padding:0;background:none}
table{border-collapse:separate;border-spacing:0;border:1px solid var(--border);border-radius:var(--r-sm);overflow:hidden;margin:14px 0;font-size:.94em}th,td{border-bottom:1px solid var(--border);padding:8px 12px;text-align:left}th+th,td+td{border-left:1px solid var(--border)}tr:last-child td{border-bottom:none}th{background:var(--bg-side);font-weight:600}.calc-block{overflow-x:auto;margin:14px 0}.calc-block table{margin:0}.calc-num{text-align:right;font-variant-numeric:tabular-nums}.calc-block tfoot td{font-weight:600;border-top:2px solid var(--border)}.calc-error{color:var(--danger-text);font-size:.9em;margin-top:4px}.calc-chart{display:block;width:100%;max-width:640px;margin-top:8px;font-size:11px}.calc-chart text{fill:var(--muted)}.calc-axis{stroke:var(--border)}.calc-line{fill:none;stroke-width:2}.calc-line-0{stroke:var(--accent)}.calc-legend.calc-line-0{fill:var(--accent);stroke:none}.calc-line-1{stroke:#d9822b}.calc-legend.calc-line-1{fill:#d9822b;stroke:none}.calc-line-2{stroke:#3f9c6b}.calc-legend.calc-line-2{fill:#3f9c6b;stroke:none}.calc-line-3{stroke:#b0558f}.calc-legend.calc-line-3{fill:#b0558f;stroke:none}.calc-bar-0{fill:var(--accent)}.calc-bar-1{fill:#d9822b}.calc-bar-2{fill:#3f9c6b}.calc-bar-3{fill:#b0558f}.cell-formula{font-variant-numeric:tabular-nums;text-decoration:underline dotted var(--border);text-underline-offset:3px}
blockquote{margin:12px 0;padding:2px 16px;border-left:3px solid var(--accent);color:var(--muted)}
.callout{--c:13 116 128;margin:14px 0;padding:12px 16px;border-radius:var(--r-md);background:rgb(var(--c)/.09);border:1px solid rgb(var(--c)/.24);color:var(--fg)}.callout-title{font-weight:600;color:rgb(var(--c))}
.callout-info,.callout-todo{--c:31 111 178}.callout-abstract,.callout-tip,.callout-hint,.callout-important{--c:13 128 120}.callout-success,.callout-check,.callout-done{--c:47 140 90}.callout-warning,.callout-caution,.callout-attention,.callout-question,.callout-faq,.callout-help{--c:196 110 10}.callout-danger,.callout-error,.callout-bug,.callout-failure,.callout-fail,.callout-missing{--c:200 60 75}.callout-quote,.callout-cite{--c:110 125 132}
[data-theme=dark] .callout{background:rgb(var(--c)/.14);border-color:rgb(var(--c)/.35)}[data-theme=dark] .callout-title{color:color-mix(in srgb,rgb(var(--c)) 62%,white)}
details.callout>summary{display:flex;align-items:center;gap:6px;cursor:pointer;list-style:none}details.callout>summary::-webkit-details-marker{display:none}
details.callout>summary::before{content:'';width:13px;height:13px;flex:none;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E") center/contain no-repeat;transition:transform .15s var(--ease)}details.callout[open]>summary::before{transform:rotate(90deg)}
.embed{border:1px solid var(--border);border-left:3px solid var(--accent);border-radius:var(--r-sm);background:var(--surface);padding:12px 16px;margin:14px 0}
.backlinks{margin-top:48px;padding-top:16px;border-top:1px solid var(--border);font-size:14px}.backlinks h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--faint)}
li.task{list-style:none;margin-left:-1.4em}li.task>p{margin:0}li.task[data-task=x],li.task[data-task=X],li.task[data-task='-']{color:var(--muted);text-decoration:line-through}
li.task input[type=checkbox]{appearance:none;width:16px;height:16px;margin:0 8px 0 0;vertical-align:-3px;display:inline-grid;place-items:center;border:1.5px solid var(--border-strong);border-radius:5px;background:var(--surface)}
li.task input[type=checkbox]:checked{background:var(--accent);border-color:var(--accent)}
li.task input[type=checkbox]:checked::after{content:'';width:11px;height:11px;background:var(--accent-ink);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center/contain no-repeat}
li.task[data-task='-'] input[type=checkbox]{background:var(--bg-soft);border-color:var(--border-strong)}li.task[data-task='-'] input[type=checkbox]::after{background:var(--muted);-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M5 12h14'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M5 12h14'/%3E%3C/svg%3E")}
li.task[data-task='/'] input[type=checkbox]{background:color-mix(in srgb,#c46e0a 18%,var(--surface));border-color:#c46e0a}li.task[data-task='/'] input[type=checkbox]::after{background:#c46e0a;-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M7 17 17 7'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M7 17 17 7'/%3E%3C/svg%3E")}
li.task[data-task='?'] input[type=checkbox]{background:color-mix(in srgb,#1f6fb2 18%,var(--surface));border-color:#1f6fb2}li.task[data-task='?'] input[type=checkbox]::after{background:#1f6fb2;-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4'/%3E%3Ccircle cx='12' cy='18' r='1' fill='%23000' stroke='none'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4'/%3E%3Ccircle cx='12' cy='18' r='1' fill='%23000' stroke='none'/%3E%3C/svg%3E")}
li.task[data-task='!'] input[type=checkbox]{background:var(--danger);border-color:var(--danger)}li.task[data-task='!'] input[type=checkbox]::after{background:#fff;-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M12 5v9'/%3E%3Ccircle cx='12' cy='18.5' r='1.2' fill='%23000' stroke='none'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M12 5v9'/%3E%3Ccircle cx='12' cy='18.5' r='1.2' fill='%23000' stroke='none'/%3E%3C/svg%3E")}
li.task[data-task='>'] input[type=checkbox]{background:var(--accent-soft);border-color:var(--accent)}li.task[data-task='>'] input[type=checkbox]::after{background:var(--accent-text);-webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E");mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E")}
.bd-media{display:flex;flex-direction:column;width:100%;max-width:560px;margin:14px 0;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);overflow:hidden;box-shadow:0 1px 2px rgb(31 48 56/.05)}.bd-media-video{max-width:100%}
.bd-media audio,.bd-media-audio video{display:none}.bd-media-stage{background:#0d1519;display:flex;justify-content:center;cursor:pointer}.bd-media-stage[hidden]{display:none}.bd-media-stage video{display:block;width:100%;max-height:68vh;border-radius:0}
.bd-media-bar{display:flex;align-items:center;gap:12px;padding:10px 14px}.bd-media-play{flex:none;width:34px;height:34px;padding:0;border:none;border-radius:999px;background:var(--accent);color:var(--accent-ink);display:inline-flex;align-items:center;justify-content:center;cursor:pointer}.bd-media-play:hover{background:color-mix(in srgb,var(--accent) 86%,var(--fg))}
.bd-media-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}.bd-media-meta{display:flex;justify-content:space-between;gap:10px;align-items:baseline}.bd-media-title{font-size:12.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bd-media-time{font:11.5px/1 var(--mono);font-variant-numeric:tabular-nums;color:var(--muted);white-space:nowrap}
.bd-media-seek{height:16px;display:flex;align-items:center;cursor:pointer}.bd-media-rail{width:100%;height:4px;border-radius:999px;background:var(--bg-soft);overflow:hidden}.bd-media-fill{height:100%;width:0;background:var(--accent);border-radius:999px}
.bd-media-rate,.bd-media-icon{border:1px solid transparent;background:none;color:var(--muted);border-radius:var(--r-sm);height:26px;padding:0 6px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font:500 11.5px var(--mono)}.bd-media-rate:hover,.bd-media-icon:hover{background:var(--bg-soft);color:var(--fg)}.bd-media-rate.is-on{background:var(--accent-soft);color:var(--accent-text)}
.math-display{display:block;text-align:center;margin:14px 0;overflow-x:auto}pre.mermaid{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);padding:16px;text-align:center}
.footnotes{font-size:14px;color:var(--muted);border-top:1px solid var(--border);margin-top:32px;padding-top:12px}
.graph{width:100%;max-width:220px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);padding:8px}.graph line{stroke:var(--border-strong);stroke-width:1.5}.graph circle{fill:var(--muted);transition:fill .14s var(--ease)}.graph a:hover circle{fill:var(--accent)}.graph .self{fill:var(--accent)}
.preview{position:absolute;z-index:25;width:440px;max-height:320px;overflow:auto;padding:12px 18px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);box-shadow:var(--shadow-lg);font-size:14px}
.login-shell{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
.login{width:100%;max-width:380px;padding:30px;display:flex;flex-direction:column;gap:14px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);box-shadow:var(--shadow-lg)}
.login h1{margin:0;display:flex;align-items:center;gap:10px;font-size:22px;letter-spacing:-.02em}
.login-error{margin:0;padding:8px 11px;border-radius:var(--r-sm);background:var(--danger-soft);color:var(--danger-text);font-size:13.5px}
.login input{padding:9px 12px;font:14px var(--font);border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg);color:var(--fg)}.login input:focus{outline:none;border-color:var(--accent)}
.login button{padding:10px 16px;font:500 14px var(--font);border:1px solid var(--accent);border-radius:var(--r-sm);background:var(--accent);color:var(--accent-ink);cursor:pointer;transition:background-color .14s var(--ease)}.login button:hover{background:color-mix(in srgb,var(--accent) 86%,var(--fg));border-color:transparent}
.site-base{margin:16px 0;border:1px solid var(--border);border-radius:var(--r-md);background:var(--surface);overflow:hidden}
.sb-tabs{display:flex;gap:4px;padding:8px 10px;border-bottom:1px solid var(--border);background:var(--bg-side);flex-wrap:wrap}
.sb-tab{padding:5px 11px;font:500 13px var(--font);border:1px solid transparent;border-radius:var(--r-sm);background:transparent;color:var(--muted);cursor:pointer}.sb-tab:hover{background:var(--bg-soft);color:var(--fg)}.sb-tab.is-on{background:var(--surface);border-color:var(--border);color:var(--accent-text)}
.sb-progress{display:inline-flex;align-items:center;gap:8px;min-width:120px}.sb-progress-track{flex:1;height:6px;min-width:60px;border-radius:999px;background:var(--bg-soft);overflow:hidden}.sb-progress-fill{display:block;height:100%;background:var(--accent);border-radius:inherit}.sb-progress-label{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}.keymap-box .km-output{display:flex;flex-wrap:wrap;gap:12px 20px}.km-context{min-width:220px;flex:1 1 260px}.km-title{font-weight:600;margin-bottom:4px}.km-general{font-size:11px;color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:0 6px}.km-table{width:100%;margin:0}.km-keys{white-space:nowrap;width:1%}.km-keys kbd{display:inline-block;min-width:1.6em;text-align:center;padding:1px 6px;font:12px var(--mono);border:1px solid var(--border-strong);border-bottom-width:2px;border-radius:5px;background:var(--surface)}.km-plus{margin:0 3px;color:var(--muted)}.km-hold,.km-note{font-size:.9em;color:var(--muted)}.km-conflict td{background:color-mix(in srgb,var(--danger) 14%,transparent)}.km-overlap td{background:color-mix(in srgb,#e0a100 16%,transparent)}.km-issue{width:100%;font-size:.9em}.km-issue-conflict{color:var(--danger-text)}.km-issue-overlap{color:#c48a00}.dialogue-box{border:1px solid var(--border);border-radius:var(--r-md);padding:10px 14px;background:var(--surface);margin:14px 0}.dlg-node{border-left:2px solid var(--border);padding:2px 0 2px 10px;margin:8px 0}.dlg-id{font:12px var(--mono);color:var(--muted)}.dlg-line{margin:4px 0}.dlg-speaker{color:var(--accent-text)}.dlg-start,.dlg-flag,.dlg-cond{font:11px var(--mono);border:1px solid var(--border);border-radius:999px;padding:0 6px}.dlg-end{color:var(--muted);font-style:italic}.dlg-issue{color:var(--danger-text);font-size:.9em}.sb-panel{padding:12px}.sb-table-wrap{overflow-x:auto}.sb-table{width:100%;margin:0}.sb-group-row td{background:var(--bg-side);font-weight:600;font-size:13px}.sb-group{margin:12px 0 8px;font-size:14px}.sb-count{color:var(--faint);font-weight:400;font-size:12px}.sb-chip{display:inline-block;padding:1px 7px;border-radius:999px;background:var(--bg-soft);font-size:12px;color:var(--fg)}.sb-empty{padding:16px;margin:0;color:var(--muted);font-size:14px}
.sb-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}.sb-card{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg);overflow:hidden}.sb-card-cover{height:110px;margin:-10px -12px 4px;background:var(--bg-soft);border-bottom:1px solid var(--border);overflow:hidden}.sb-card-cover img{width:100%;height:100%;object-fit:cover;display:block;border-radius:0}.sb-card-title{font-weight:600;font-size:14px}.sb-card-prop{display:flex;justify-content:space-between;gap:8px;font-size:12.5px}.sb-card-prop>span:first-child{color:var(--muted)}
.sb-list{margin:4px 0;padding-left:20px}.sb-list li{margin:4px 0}.sb-list-meta{margin-left:8px;font-size:12.5px;color:var(--muted)}
.sb-kanban{display:flex;gap:10px;overflow-x:auto;align-items:flex-start}.sb-col{flex:0 0 220px;display:flex;flex-direction:column;gap:8px;padding:8px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg-side)}.sb-col-head{font-weight:600;font-size:13px}.sb-lanes{display:flex;flex-direction:column;gap:12px}.sb-lane-head{font-size:13px;font-weight:600;color:var(--muted);margin-bottom:6px}
.sb-cal-title{font-weight:600;margin-bottom:8px}.sb-cal-wdays,.sb-cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}.sb-cal-wdays div{text-align:center;font-size:11px;font-weight:600;color:var(--faint)}.sb-cal-cell{min-height:68px;padding:5px;border:1px solid var(--border);border-radius:6px;background:var(--bg);display:flex;flex-direction:column;gap:3px}.sb-cal-cell.is-out{opacity:.5;background:var(--bg-side)}.sb-cal-day{font-size:11.5px;font-weight:600;color:var(--muted)}.sb-cal-ev{font-size:11.5px;padding:2px 5px;border-radius:4px;background:var(--accent-soft);color:var(--accent-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.site-canvas{position:relative;margin:16px 0;border:1px solid var(--border);border-radius:var(--r-md);background:radial-gradient(circle,var(--border) 1px,transparent 1px) 0 0/20px 20px var(--bg-side);overflow:hidden}
.sc-toolbar{position:absolute;top:10px;right:10px;z-index:5;display:flex;gap:4px}.sc-btn{padding:4px 9px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);color:var(--fg);font:500 12.5px var(--font);cursor:pointer}.sc-btn:hover{background:var(--bg-soft)}
.sc-viewport{position:relative;width:100%;height:520px;overflow:hidden;cursor:grab;touch-action:none}.sc-viewport:active{cursor:grabbing}
.sc-stage{position:relative;transform-origin:0 0}.sc-edges{position:absolute;inset:0;pointer-events:none;overflow:visible}.sc-edge-label{fill:var(--fg);font:12px var(--font);paint-order:stroke;stroke:var(--bg-side);stroke-width:4px}
.sc-node{position:absolute;border:1.5px solid var(--sc-c,var(--border-strong));border-radius:var(--r-sm);background:var(--surface);overflow:hidden;display:flex;flex-direction:column;box-shadow:0 2px 8px rgb(0 0 0/.06)}.sc-node.has-color{background:color-mix(in srgb,var(--sc-c) 10%,var(--surface))}
.sc-group{background:color-mix(in srgb,var(--sc-c,var(--accent)) 7%,transparent);border-style:dashed;box-shadow:none}.sc-group-label{padding:6px 10px;font-size:13px;font-weight:600;color:var(--sc-c,var(--muted))}
.sc-file-head{padding:6px 10px;border-bottom:1px solid var(--border);background:var(--bg-side);font-size:13px;font-weight:600}.sc-muted{color:var(--muted)}.sc-body{padding:10px 12px;font-size:13.5px;overflow:auto;flex:1}.sc-body>:first-child{margin-top:0}.sc-body>:last-child{margin-bottom:0}.sc-media{width:100%;height:100%;display:flex;align-items:center;justify-content:center}.sc-media img{max-width:100%;max-height:100%;object-fit:contain;border-radius:0}.sc-empty{padding:24px;color:var(--muted)}
@media (max-width:1000px){.layout{grid-template-columns:minmax(0,1fr);gap:20px;padding:20px 16px}nav,aside{position:static;max-height:none}aside{display:none}#q{width:160px}}`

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
  const html = `<!doctype html><html lang="${site.settings.lang === 'en' ? 'en' : 'ru'}" data-theme="${esc(site.settings.theme ?? 'auto')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(site.settings.title || 'Bedrock')}</title>${FAVICON_LINK}<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700&display=swap"><style>${CSS}</style></head>
<body><div class="login-shell"><form class="login" method="post" action="${site.base}/login"><h1><span class="brand-mark" aria-hidden="true"></span>${esc(site.settings.title || 'Bedrock')}</h1>${failed ? `<p class="login-error">${w.wrong}</p>` : ''}
<input type="hidden" name="next" value="${esc(next)}"><input type="password" name="password" placeholder="${w.password}" autofocus required><button type="submit">${w.enter}</button></form></div></body></html>`
  return new Response(html, { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

/**
 * Answers a request under the site (`rest`: the path after /site/<vault>). `site` is null when publishing is off.
 * `blob` reads an attachment's bytes; `secret` signs login cookies.
 */
export async function serveSite(
  req: Request,
  rest: string,
  site: Site | null,
  blob: (hash: string) => Promise<ReadableStream | Uint8Array | null> | ReadableStream | Uint8Array | null,
  secret: () => Promise<string>,
): Promise<Response> {
  if (!site) return new Response('Not found', { status: 404 })
  const url = new URL(req.url)
  const s = site.settings
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': s.password ? 'private, no-store' : 'public, max-age=60',
  }
  const siteCsp =
    "default-src 'self'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' data: https:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  if (s.noindex) headers['X-Robots-Tag'] = 'noindex, nofollow'
  const send = (body: BodyInit, type: string, status = 200) => {
    const h: Record<string, string> = { ...headers, 'Content-Type': type }
    if (type.startsWith('text/html') && !h['Content-Security-Policy']) h['Content-Security-Policy'] = siteCsp
    return new Response(body, { status, headers: h })
  }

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
    const bytes = await blob(hash)
    if (!bytes) return new Response('Not found', { status: 404 })
    headers['Content-Security-Policy'] = 'sandbox' // an SVG opened directly must not run scripts on this origin
    if (!s.password && rest !== '/publish.css') headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    return send(bytes as BodyInit, rest === '/publish.css' ? 'text/css; charset=utf-8' : site.mime(hash))
  }
  let page: string | null = null
  try {
    page = site.page(decodeURIComponent(rest.slice(1)).replace(/\/+$/, ''))
  } catch {}
  return page ? send(page, 'text/html; charset=utf-8') : send('Not found', 'text/plain; charset=utf-8', 404)
}
