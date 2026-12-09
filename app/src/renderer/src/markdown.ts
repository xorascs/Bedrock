// Markdown -> HTML for Reading view and for blocks rendered inside Live Preview (tables, callouts).
import DOMPurify from 'dompurify'
import { languages } from '@codemirror/language-data'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import { Bug, Check, ChevronDown, CircleCheck, CircleHelp, ClipboardList, Copy, createElement, Flame, type IconNode, Info, List, Maximize2, Minimize2, Pencil, Quote, TriangleAlert, X, Zap, ZoomIn, ZoomOut } from 'lucide'
import MarkdownIt from 'markdown-it'
import footnote from 'markdown-it-footnote'
import mark from 'markdown-it-mark'
import { renderCalc } from './bases/calc'
import { renderDialogue } from './dialogueView'
import { renderKeymap } from './keymapView'
import { applyTableFormulas } from './tableFormulas'
import { openImageLightbox } from './lightbox'
import './markdown-extra.css'
import { findInlineMath, renderMath } from './math'
import { createMediaPlayer } from './mediaPlayer'
import { renderSettings } from './renderSettings'
import { colorHighlights, embedFrameUrl, isWideMermaid, MERMAID_FONT_SIZE, toggleWideMermaid } from './syntaxExtras'
import { resolveIcon } from './lucideIcons'
import { splitRow, TABLE_TASK_RE, unescapeTableCell } from './tables'
import { tx } from './i18n.ts'
import { checkUnityPathStatus, getGhItemCached, githubConfig, openUnityPreview } from './githubClient'
import type { GhItemInfo, GhItemKind } from '../../../../shared/github.ts'

// breaks: Obsidian keeps single line breaks by default (renderMarkdown follows the "strict line breaks" setting)
const md = new MarkdownIt({ html: true, linkify: true, breaks: true }).use(mark).use(footnote)

// ![](https://youtube…) / Vimeo / a tweet: the player instead of a picture; ![](x.png#invert) inverts in the dark theme; ![alt|200x100](url) sets size
const renderImage = md.renderer.rules.image!
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]
  const src = String(token.attrGet('src') ?? '')
  const frame = embedFrameUrl(src)
  if (frame) return `<iframe class="embed-frame embed-${frame.kind}" src="${md.utils.escapeHtml(frame.url)}" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
  if (/#invert$/.test(src)) token.attrJoin('class', 'invert')
  const alt = token.content ?? ''
  const sizeMatch = /^(.*?)\|(\d+)(?:x(\d+))?$/.exec(alt.trim())
  if (sizeMatch) {
    token.attrSet('width', sizeMatch[2])
    if (sizeMatch[3]) token.attrSet('height', sizeMatch[3])
    token.content = sizeMatch[1].trim()
    if (token.children) {
      for (const c of token.children) {
        if (c.type === 'text') c.content = c.content.replace(/\|\d+(?:x\d+)?\s*$/, '').trimEnd()
      }
    }
  }
  return renderImage(tokens, idx, options, env, self)
}

// Raw <iframe> from a note: https only, always sandboxed (frames can't reach the app; CSP frame-src allows https:).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName !== 'IFRAME') return
  if (!/^https:\/\//i.test(node.getAttribute('src') ?? '')) node.removeAttribute('src')
  node.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups')
})

// [[target|alias]] and ![[embed]]
md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const start = state.pos
  const embed = state.src.charCodeAt(start) === 0x21 // !
  const open = start + (embed ? 1 : 0)
  if (state.src.slice(open, open + 2) !== '[[') return false
  const close = state.src.indexOf(']]', open + 2)
  if (close < 0 || state.src.slice(open + 2, close).includes('\n')) return false
  if (!silent) {
    const inner = state.src.slice(open + 2, close)
    const parts = inner.split('|').map((p) => p.trim())
    const target = parts[0]
    const last = parts.length > 1 ? parts[parts.length - 1] : ''
    const size = embed && /^\d+(?:x\d+)?$/.test(last) ? last : ''
    const alias = parts.length > 1 ? parts[1] : undefined
    const token = state.push('wikilink', '', 0)
    token.meta = { target, text: alias || target, embed, size }
  }
  state.pos = close + 2
  return true
})
md.renderer.rules.wikilink = (tokens, idx) => {
  const { target, text, embed, size } = tokens[idx].meta as { target: string; text: string; embed: boolean; size: string }
  if (!embed && /^unity:/i.test(target)) {
    const query = target.slice(6).trim()
    const label = text === target ? query : text
    return `<a class="unity-link" data-unity-target="${md.utils.escapeHtml(query)}">${md.utils.escapeHtml(label)}</a>`
  }
  const t = md.utils.escapeHtml(target)
  const sizeAttr = size ? ` data-size="${size}"` : '' // ![[image.png|200x100]] or ![[image.png|alt|200x100]]
  return embed ? `<span class="embed" data-embed="${t}"${sizeAttr}></span>` : `<a class="internal-link" data-target="${t}">${md.utils.escapeHtml(text)}</a>`
}

// %%comment%% is hidden when reading (inline and multiline blocks)
md.block.ruler.before('fence', 'comment_block', (state, startLine, endLine, silent) => {
  const line = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
  const first = line(startLine)
  if (!first.startsWith('%%')) return false
  if (first.indexOf('%%', 2) >= 0) return false
  let last = startLine + 1
  for (; last < endLine; last++) {
    if (line(last).includes('%%')) break
  }
  if (silent) return true
  state.line = Math.min(last + 1, endLine)
  const token = state.push('comment_block', '', 0)
  token.block = true
  token.map = [startLine, state.line]
  return true
})
md.renderer.rules.comment_block = () => ''

md.inline.ruler.before('emphasis', 'comment', (state, silent) => {
  if (state.src.slice(state.pos, state.pos + 2) !== '%%') return false
  const close = state.src.indexOf('%%', state.pos + 2)
  if (close < 0) return false
  if (!silent) state.push('comment', '', 0)
  state.pos = close + 2
  return true
})
md.renderer.rules.comment = () => ''

// $formula$ and $$formula$$ inside a line
md.inline.ruler.before('escape', 'math', (state, silent) => {
  const m = findInlineMath(state.src, state.pos, state.posMax)
  if (!m) return false
  if (!silent) {
    const token = state.push('math', '', 0)
    token.content = m.tex
    token.markup = m.display ? '$$' : '$'
  }
  state.pos = m.to
  return true
})
md.renderer.rules.math = (tokens, idx) => renderMath(tokens[idx].content, tokens[idx].markup === '$$')

// $$ on its own line … $$: a display formula block
md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
  const lineText = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  const first = lineText(startLine)
  if (!first.startsWith('$$')) return false
  let last = startLine
  let tex: string
  const rest = first.slice(2).trimEnd()
  if (rest.endsWith('$$')) tex = rest.slice(0, -2) // $$x$$ on one line
  else {
    const lines = [rest]
    for (last = startLine + 1; last < endLine; last++) {
      const text = lineText(last).trimEnd()
      if (text.endsWith('$$')) {
        lines.push(text.slice(0, -2))
        break
      }
      lines.push(lineText(last))
    }
    if (last >= endLine) return false
    tex = lines.join('\n')
  }
  if (silent) return true
  state.line = last + 1
  const token = state.push('math_block', 'div', 0)
  token.block = true
  token.content = tex
  token.map = [startLine, state.line]
  return true
})
md.renderer.rules.math_block = (tokens, idx) => `<div class="math-block">${renderMath(tokens[idx].content, true)}</div>\n`

// #tag
md.inline.ruler.after('wikilink', 'tag', (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x23) return false
  if (state.pos > 0 && !/\s/.test(state.src[state.pos - 1])) return false
  const m = /^#([\p{L}\p{N}_\-/]+)/u.exec(state.src.slice(state.pos))
  if (!m || /^\d+$/.test(m[1])) return false
  if (!silent) state.push('tag', '', 0).content = m[1]
  state.pos += m[0].length
  return true
})
md.renderer.rules.tag = (tokens, idx) => `<a class="tag">#${md.utils.escapeHtml(tokens[idx].content)}</a>`

// Remember source lines so a click on a checkbox can toggle the right task.
md.renderer.rules.list_item_open = (tokens, idx, options, _env, self) => {
  const line = tokens[idx].map?.[0]
  if (line !== undefined) tokens[idx].attrSet('data-line', String(line))
  return self.renderToken(tokens, idx, options)
}

// GFM tables using splitRow so pipes inside `inline code` and $LaTeX$ stay inside their cell.
md.block.ruler.at(
  'table',
  (state, startLine, endLine, silent) => {
    if (startLine + 2 > endLine) return false
    const lineOf = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
    const delimLine = startLine + 1
    if (state.sCount[delimLine] < state.blkIndent || state.sCount[delimLine] - state.blkIndent >= 4) return false
    const delimRaw = lineOf(delimLine)
    if (!delimRaw || !/^[\s|:-]+$/.test(delimRaw) || !delimRaw.includes('-') || /^-\s/.test(delimRaw)) return false
    const delimParts = delimRaw.split('|')
    const aligns: string[] = []
    for (let i = 0; i < delimParts.length; i++) {
      const t = delimParts[i].trim()
      if (!t) {
        if (i === 0 || i === delimParts.length - 1) continue
        return false
      }
      if (!/^:?-+:?$/.test(t)) return false
      aligns.push(t.endsWith(':') ? (t.startsWith(':') ? 'center' : 'right') : t.startsWith(':') ? 'left' : '')
    }
    if (state.sCount[startLine] - state.blkIndent >= 4) return false
    const headRaw = lineOf(startLine).trim()
    if (!headRaw.includes('|')) return false
    let columns = splitRow(headRaw)
    const columnCount = columns.length
    if (columnCount === 0 || columnCount !== aligns.length) return false
    if (silent) return true

    const oldParent = state.parentType
    state.parentType = 'table' as typeof state.parentType
    const terminators = state.md.block.ruler.getRules('blockquote')
    const tableLines: [number, number] = [startLine, 0]
    state.push('table_open', 'table', 1).map = tableLines
    state.push('thead_open', 'thead', 1).map = [startLine, startLine + 1]
    state.push('tr_open', 'tr', 1).map = [startLine, startLine + 1]
    for (let i = 0; i < columnCount; i++) {
      const th = state.push('th_open', 'th', 1)
      th.attrs = [['data-line', String(startLine)], ['data-col', String(i)], ...(aligns[i] ? [['style', `text-align:${aligns[i]}`] as [string, string]] : [])]
      const inline = state.push('inline', '', 0)
      inline.content = unescapeTableCell(columns[i])
      inline.children = []
      state.push('th_close', 'th', -1)
    }
    state.push('tr_close', 'tr', -1)
    state.push('thead_close', 'thead', -1)

    let tbodyLines: [number, number] | undefined
    let autocompleted = 0
    let nextLine = startLine + 2
    for (; nextLine < endLine; nextLine++) {
      if (state.sCount[nextLine] < state.blkIndent || state.sCount[nextLine] - state.blkIndent >= 4) break
      if (terminators.some((fn) => fn(state, nextLine, endLine, true))) break
      const rowRaw = lineOf(nextLine).trim()
      if (!rowRaw) break
      columns = splitRow(rowRaw)
      autocompleted += columnCount - columns.length
      if (autocompleted > 0x10000) break
      if (nextLine === startLine + 2) {
        tbodyLines = [startLine + 2, 0]
        state.push('tbody_open', 'tbody', 1).map = tbodyLines
      }
      state.push('tr_open', 'tr', 1).map = [nextLine, nextLine + 1]
      for (let i = 0; i < columnCount; i++) {
        const td = state.push('td_open', 'td', 1)
        td.attrs = [['data-line', String(nextLine)], ['data-col', String(i)], ...(aligns[i] ? [['style', `text-align:${aligns[i]}`] as [string, string]] : [])]
        const inline = state.push('inline', '', 0)
        inline.content = columns[i] ? unescapeTableCell(columns[i]) : ''
        inline.children = []
        state.push('td_close', 'td', -1)
      }
      state.push('tr_close', 'tr', -1)
    }
    if (tbodyLines) {
      tbodyLines[1] = nextLine
      state.push('tbody_close', 'tbody', -1)
    }
    state.push('table_close', 'table', -1)
    tableLines[1] = nextLine
    state.parentType = oldParent
    state.line = nextLine
    return true
  },
  { alt: ['paragraph', 'reference'] },
)

const CALLOUT_ALIASES: Record<string, string> = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure',
  error: 'danger', cite: 'quote',
}
export const CALLOUT_TYPES = new Set(['note', 'abstract', 'info', 'todo', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote'])
const CALLOUT_ICONS: Record<string, IconNode> = {
  note: Pencil, abstract: ClipboardList, info: Info, todo: CircleCheck, tip: Flame, success: Check, question: CircleHelp,
  warning: TriangleAlert, failure: X, danger: Zap, bug: Bug, example: List, quote: Quote,
}

/** Sanitized HTML (notes come from other people: no scripts or handlers; iframes only sandboxed https). */
export function renderMarkdown(source: string, lineOffset = 0): string {
  md.set({ breaks: !renderSettings().strictLineBreaks })
  const html = colorHighlights(md.render(source, {}))
  const clean = DOMPurify.sanitize(html, {
    ADD_TAGS: ['iframe'],
    ADD_ATTR: ['data-target', 'data-line', 'data-col', 'allow', 'allowfullscreen', 'frameborder', 'referrerpolicy'],
  })
  if (!lineOffset) return clean
  return clean.replace(/data-line="(\d+)"/g, (_m, n) => `data-line="${Number(n) + lineOffset}"`)
}

/** Splits text into plain and matched parts (same shape as search.ts ParsedQuery.highlight). */
export type SnippetHighlight = (text: string) => { text: string; hit: boolean }[]

/** Compact Markdown preview into `el` (Search, Backlinks, ```query): sanitized HTML, disabled task boxes, and text-node match highlights. */
export function renderSnippetInto(el: HTMLElement, source: string, highlight?: SnippetHighlight) {
  el.innerHTML = renderMarkdown(source)
  for (const span of el.querySelectorAll<HTMLElement>('span.embed[data-embed]')) {
    span.className = 'snippet-embed'
    span.textContent = span.dataset.embed ?? ''
  }
  for (const img of el.querySelectorAll<HTMLImageElement>('img')) {
    const label = document.createElement('span')
    label.className = 'snippet-embed'
    label.textContent = img.alt || img.getAttribute('src') || ''
    img.replaceWith(label)
  }
  for (const li of el.querySelectorAll<HTMLElement>('li')) {
    const first = li.firstChild
    const text = first?.nodeType === Node.TEXT_NODE && first.textContent?.trim() ? first : li.firstElementChild?.firstChild
    const m = text && /^\[(.)\] /.exec(text.textContent ?? '')
    if (!text || !m) continue
    text.textContent = text.textContent!.slice(4)
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'task-checkbox'
    box.dataset.task = m[1]
    box.checked = m[1] !== ' '
    box.disabled = true
    li.classList.add('task-item')
    li.dataset.task = m[1]
    if (box.checked) li.classList.add('is-checked')
    li.prepend(box)
  }
  enhanceTableCheckboxes(el, true)
  if (!highlight) return
  const nodes: Text[] = []
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.nodeValue) nodes.push(child as Text)
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = (child as Element).tagName.toUpperCase()
        if (tag !== 'SVG' && tag !== 'MATH' && tag !== 'STYLE' && tag !== 'SCRIPT') walk(child)
      }
    }
  }
  walk(el)
  for (const node of nodes) {
    const parts = highlight(node.nodeValue!)
    if (parts.length === 1 && !parts[0].hit) continue
    const frag = document.createDocumentFragment()
    for (const p of parts) {
      if (p.hit) {
        const m = document.createElement('mark')
        m.className = 'search-hit'
        m.textContent = p.text
        frag.append(m)
      } else {
        frag.append(p.text)
      }
    }
    node.replaceWith(frag)
  }
}

/** A live view inside a note: an embedded base, canvas, PDF viewer, or editable note/section. */
export type WidgetSpec =
  | { kind: 'base'; path?: string; yaml?: string; view?: string }
  | { kind: 'canvas'; path: string }
  | { kind: 'pdf'; path: string; sub?: string }
  | { kind: 'note'; id: string; target: string; sub: string; onEditRaw?: () => void }
/** What ![[target]] shows: a note or section ("Note#Heading"), an attachment, a base or canvas; null when there is none. */
export type EmbedSource = (target: string) => { id?: string; markdown: string; sub?: string } | { url: string; media: 'image' | 'audio' | 'video' | 'pdf' } | { widget: WidgetSpec } | null

let mountWidget: ((el: HTMLElement, spec: WidgetSpec) => void) | null = null
/** Set by the app: renders bases, canvases, PDFs, and editable note embeds (React) into embeds. */
export function setWidgetMounter(mount: typeof mountWidget) {
  mountWidget = mount
}
/** Mounts a live widget (base/canvas/PDF/editable note) into a new container element; null when no mounter is registered. */
export function createWidgetElement(spec: WidgetSpec): HTMLElement | null {
  if (!mountWidget) return null
  const box = document.createElement('div')
  box.className = spec.kind === 'note' ? 'embed-widget embed-note-widget' : 'embed-widget'
  mountWidget(box, spec)
  return box
}
let openLinkHandler: ((target: string) => void) | null = null
/** Set by the app: lets Mermaid `class node internal-link` open vault notes. */
export function setLinkOpener(fn: typeof openLinkHandler) {
  openLinkHandler = fn
}
/** Renders a ```lang block (reading view and Live Preview) into `el`, which replaces the code block. */
export type CodeBlockRenderer = (el: HTMLElement, source: string) => void
const codeBlocks = new Map<string, CodeBlockRenderer>()
/** Lets a module draw its own code blocks, e.g. ```query. */
export function registerCodeBlock(lang: string, render: CodeBlockRenderer) {
  codeBlocks.set(lang.toLowerCase(), render)
}
export const hasCodeBlock = (lang: string) => codeBlocks.has(lang.toLowerCase())

registerCodeBlock('mermaid', (el, source) => {
  el.classList.add('mermaid-diagram')
  void renderMermaid(el, source)
})
registerCodeBlock('base', (el, source) => el.append(widget({ kind: 'base', yaml: source })))
registerCodeBlock('calc', renderCalc)
registerCodeBlock('keymap', renderKeymap)
registerCodeBlock('dialogue', renderDialogue)

function widget(spec: WidgetSpec): HTMLElement {
  const holder = document.createElement('div')
  holder.className = 'embed-widget'
  if (mountWidget) mountWidget(holder, spec)
  else holder.textContent = tx('Не удалось показать')
  return holder
}

/** Callouts, task checkboxes and ![[embeds]] need the DOM; call after inserting renderMarkdown's output. */
export function enhance(root: HTMLElement, embed?: EmbedSource, depth = 0) {
  applyTableFormulas(root)
  for (const span of root.querySelectorAll<HTMLElement>('span.embed[data-embed]')) {
    const target = span.dataset.embed!
    const source = embed && depth < 3 ? embed(target) : null // depth: a note embedding itself stops here
    const link = document.createElement('a')
    link.className = 'internal-link embed-link'
    link.dataset.target = target
    link.textContent = target
    if (!source) {
      span.classList.add('is-missing')
      span.replaceChildren(link)
      continue
    }
    if ('widget' in source) {
      span.classList.add('embed-media') // the base or canvas draws its own frame
      span.replaceChildren(widget(source.widget))
      continue
    }
    if ('url' in source) {
      span.classList.add('embed-media')
      const media = mediaElement(source.url, source.media, span.dataset.size)
      if (/#invert\b/.test(target)) media.classList.add('invert')
      span.replaceChildren(media)
      continue
    }
    const body = document.createElement('div')
    body.className = 'embed-body'
    body.innerHTML = renderMarkdown(source.markdown)
    enhance(body, embed, depth + 1)
    // Checkboxes inside an embed belong to another note: shown, not toggled from here.
    for (const box of body.querySelectorAll<HTMLInputElement>('input.task-checkbox')) box.disabled = true
    span.replaceChildren(link, body)
  }
  for (const pre of [...root.querySelectorAll<HTMLElement>('pre')]) {
    const code = pre.querySelector<HTMLElement>(':scope > code')
    if (!code) continue
    const lang = /language-(\S+)/.exec(code.className)?.[1] ?? ''
    const render = lang ? codeBlocks.get(lang.toLowerCase()) : undefined
    if (render) {
      const box = document.createElement('div')
      box.className = 'code-block-rendered'
      pre.replaceWith(box)
      try {
        render(box, code.textContent ?? '')
      } catch (e) {
        box.classList.add('is-error')
        box.textContent = tx("Ошибка в блоке {0}: {1}", lang, (e as Error).message)
      }
      continue
    }
    const raw = code.textContent ?? ''
    if (lang) void highlightCode(code, lang, raw)
    pre.classList.add('has-copy')
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'code-copy-btn'
    copy.title = tx('Копировать код')
    copy.append(createElement(Copy, { width: 13, height: 13, 'stroke-width': 2 }))
    copy.onclick = (e) => {
      e.stopPropagation()
      void navigator.clipboard.writeText(raw)
      copy.replaceChildren(createElement(Check, { width: 13, height: 13, 'stroke-width': 2 }))
      setTimeout(() => copy.replaceChildren(createElement(Copy, { width: 13, height: 13, 'stroke-width': 2 })), 1400)
    }
    pre.append(copy)
  }
  // ![alt](image.png) pointing into the vault + click to open Lightbox
  for (const img of root.querySelectorAll<HTMLImageElement>('img[src]')) {
    const src = img.getAttribute('src')!
    if (/#invert$/.test(src)) img.classList.add('invert')
    if (!/^[a-z][a-z0-9+.-]*:/i.test(src) && embed) {
      let target = src
      try {
        target = decodeURIComponent(src)
      } catch {
        // keep as written
      }
      const source = embed(target)
      if (source && 'url' in source) img.src = source.url
    }
    if (!img.dataset.lightbox) {
      img.dataset.lightbox = '1'
      img.style.cursor = 'zoom-in'
      img.addEventListener('click', (e) => {
        if (img.closest('.cm-rendered')) return
        e.stopPropagation()
        openImageLightbox(img.currentSrc || img.src, img.alt)
      })
    }
  }
  const callouts: HTMLElement[] = []
  for (const quote of root.querySelectorAll('blockquote')) {
    const first = quote.firstElementChild
    const head = first?.firstChild
    if (!first || head?.nodeType !== Node.TEXT_NODE) continue
    const m = /^\[!([\w-]+)\]([+-]?)[ \t]*/.exec(head.textContent!)
    if (!m) continue
    const raw = m[1].toLowerCase()
    const type = CALLOUT_TYPES.has(raw) ? raw : (CALLOUT_ALIASES[raw] ?? raw) // unknown: own name, styled as note unless CSS says otherwise
    head.textContent = head.textContent!.slice(m[0].length)
    // Collect everything on the first line (including **bold**, links, inline code) into the callout title.
    const titleNodes: Node[] = []
    while (first.firstChild) {
      const n = first.firstChild
      if (n.nodeName === 'BR') {
        n.remove()
        break
      }
      if (n.nodeType === Node.TEXT_NODE) {
        const nl = n.textContent!.indexOf('\n')
        if (nl >= 0) {
          const before = n.textContent!.slice(0, nl)
          if (before) titleNodes.push(document.createTextNode(before))
          n.textContent = n.textContent!.slice(nl + 1)
          break
        }
      }
      titleNodes.push(first.removeChild(n))
    }
    const callout = document.createElement(m[2] ? 'details' : 'div')
    callout.className = 'callout'
    callout.dataset.callout = type
    if (m[2] !== '-') callout.setAttribute('open', '')
    const title = document.createElement(m[2] ? 'summary' : 'div')
    title.className = 'callout-title'
    const titleText = document.createElement('span')
    titleText.className = 'callout-title-inner'
    const hasTitle = titleNodes.some((n) => (n.textContent ?? '').trim().length > 0)
    if (hasTitle) titleText.append(...titleNodes)
    else titleText.textContent = raw[0].toUpperCase() + raw.slice(1)
    title.append(calloutIcon(CALLOUT_ICONS[type] ?? Pencil), titleText)
    if (m[2]) {
      const fold = document.createElement('span')
      fold.className = 'callout-fold'
      fold.append(createElement(ChevronDown, { width: 15, height: 15, 'stroke-width': 2 }))
      title.append(fold)
    }
    const content = document.createElement('div')
    content.className = 'callout-content'
    if (!first.textContent!.trim() && !first.querySelector('img, svg, iframe, input')) first.remove()
    content.append(...quote.childNodes)
    if (content.childNodes.length) callout.append(title, content)
    else callout.append(title)
    quote.replaceWith(callout)
    callouts.push(callout)
  }
  if (callouts.length) requestAnimationFrame(() => styleCallouts(callouts))
  // Footnote references show their text on hover.
  for (const ref of root.querySelectorAll<HTMLAnchorElement>('sup.footnote-ref > a[href^="#"]')) {
    const id = ref.getAttribute('href')!.slice(1)
    const note = [...root.querySelectorAll<HTMLElement>('li.footnote-item')].find((li) => li.id === id)
    if (note) ref.title = note.textContent!.replace(/↩︎?/g, '').trim()
  }
  for (const li of root.querySelectorAll<HTMLElement>('li[data-line]')) {
    const first = li.firstChild
    const text = first?.nodeType === Node.TEXT_NODE && first.textContent?.trim() ? first : li.firstElementChild?.firstChild
    const m = text && /^\[(.)\] /.exec(text.textContent ?? '')
    if (!text || !m) continue
    text.textContent = text.textContent!.slice(4)
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'task-checkbox'
    box.dataset.task = m[1]
    box.checked = m[1] !== ' '
    li.classList.add('task-item')
    li.dataset.task = m[1]
    if (box.checked) li.classList.add('is-checked')
    li.prepend(box)
  }
  enhanceTableCheckboxes(root, false)
  enhanceUnityAndGithub(root)
  for (const p of postProcessors) {
    try {
      p(root)
    } catch (e) {
      console.error('Markdown post-processor failed', e)
    }
  }
}

/** Turns `[ ]`/`[x]` markers at cell starts (or right after `<br>`) into task checkboxes inside table cells. */
function enhanceTableCheckboxes(root: HTMLElement, disabled: boolean) {
  for (const cell of root.querySelectorAll<HTMLTableCellElement>('td, th')) {
    let atStart = true
    let index = 0
    for (const node of [...cell.childNodes]) {
      if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'BR') {
        atStart = true
        continue
      }
      if (atStart && node.nodeType === Node.TEXT_NODE) {
        const raw = node.textContent ?? ''
        const m = TABLE_TASK_RE.exec(raw)
        if (m) {
          node.textContent = raw.slice(m[0].length)
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.className = 'task-checkbox table-task-checkbox'
          box.dataset.task = m[2]
          box.dataset.taskIndex = String(index++)
          box.checked = m[2] !== ' '
          if (disabled) box.disabled = true
          cell.insertBefore(box, node)
        }
        atStart = false
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        atStart = false
      }
    }
  }
}

const postProcessors = new Set<(el: HTMLElement) => void>()
/** Runs after a note is rendered (reading view, embeds, hover previews): Obsidian plugins' registerMarkdownPostProcessor. */
export function registerPostProcessor(fn: (el: HTMLElement) => void): () => void {
  postProcessors.add(fn)
  return () => void postProcessors.delete(fn)
}

const calloutIcon = (icon: IconNode) => createElement(icon, { width: 16, height: 16, 'stroke-width': 2 })

/**
 * Callout types from CSS, as in Obsidian: `--callout-color: r, g, b` and `--callout-icon: lucide-name`.
 * Runs once the callouts are in the page (computed styles need it).
 */
function styleCallouts(callouts: HTMLElement[]) {
  for (const callout of callouts) {
    if (!callout.isConnected) continue
    const style = getComputedStyle(callout)
    const color = style.getPropertyValue('--callout-color').trim()
    if (color) callout.style.setProperty('--c', color.replace(/,/g, ' '))
    const name = style.getPropertyValue('--callout-icon').trim().replace(/^["']|["']$/g, '').replace(/^lucide-/, '')
    if (!name) continue
    void resolveIcon(name).then((icon) => {
      if (icon && callout.isConnected) callout.querySelector('.callout-title > svg')?.replaceWith(calloutIcon(icon))
    })
  }
}

let mermaidId = 0
let mermaidObserverStarted = false

function watchMermaidTheme() {
  if (mermaidObserverStarted || typeof MutationObserver === 'undefined') return
  mermaidObserverStarted = true
  new MutationObserver(() => {
    for (const el of document.querySelectorAll<HTMLElement>('.mermaid-diagram[data-mermaid-source]')) {
      if (el.closest('.markdown-body[data-theme="light"]')) continue
      void renderMermaid(el, el.dataset.mermaidSource!)
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
}

export async function highlightCode(el: HTMLElement, lang: string, source: string) {
  const desc = languages.find((l) => l.name.toLowerCase() === lang.toLowerCase() || l.alias.some((a) => a.toLowerCase() === lang.toLowerCase()))
  if (!desc) return
  try {
    const support = await desc.load()
    if (!el.isConnected) return
    const tree = support.language.parser.parse(source)
    const frag = document.createDocumentFragment()
    let pos = 0
    highlightTree(tree, classHighlighter, (from, to, cls) => {
      if (from > pos) frag.append(source.slice(pos, from))
      const span = document.createElement('span')
      span.className = cls
      span.textContent = source.slice(from, to)
      frag.append(span)
      pos = to
    })
    if (pos < source.length) frag.append(source.slice(pos))
    el.replaceChildren(frag)
  } catch {
    // leave plain text when a grammar fails to load
  }
}

/** Reads Bedrock's active CSS tokens to theme Mermaid diagrams cleanly without stock purple/blue defaults. */
function mermaidThemeVariables(dark: boolean): Record<string, string | boolean> {
  const css = getComputedStyle(document.documentElement)
  // Mermaid parses only plain colours: a token like color-mix(…) (accent-derived themes) is painted as one canvas
  // pixel and read back as rgb (fillStyle itself would serialize it as color(srgb …), which Mermaid rejects too).
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const plain = (value: string, fallback: string) => {
    if (!ctx || /^#[\da-f]{3,8}$/i.test(value) || /^rgba?\(/i.test(value)) return value
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = fallback
    ctx.fillStyle = value // ignored when not a colour, leaving the fallback
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 1000) / 1000})`
  }
  const v = (name: string, fallback: string) => {
    const raw = css.getPropertyValue(name).trim()
    return !raw ? fallback : name.startsWith('--font') ? raw : plain(raw, fallback)
  }
  const bg = dark ? v('--surface', '#1c2a31') : v('--surface', '#ffffff')
  const bgSide = dark ? v('--bg-side', '#18242a') : v('--bg-side', '#eef2f4')
  const bgSoft = dark ? v('--bg-soft', '#22323a') : v('--bg-soft', '#e3e9ec')
  const text = dark ? v('--text', '#e6edf0') : v('--text', '#1f3038')
  const muted = dark ? v('--muted', '#9ea9ae') : v('--muted', '#5d6b72')
  const border = dark ? v('--border-strong', '#384a53') : v('--border-strong', '#c3ced3')
  const accent = dark ? v('--accent', '#4cc2cd') : v('--accent', '#0d7480')
  const accentSoft = dark ? v('--accent-soft', '#173c42') : v('--accent-soft', '#dbeef0')
  const font = v('--font-text', "'Onest Variable', system-ui, sans-serif")
  return {
    darkMode: dark,
    background: bg,
    fontFamily: font,
    fontSize: MERMAID_FONT_SIZE,
    primaryColor: accentSoft,
    primaryTextColor: text,
    primaryBorderColor: accent,
    secondaryColor: bgSide,
    secondaryTextColor: text,
    secondaryBorderColor: border,
    tertiaryColor: bgSoft,
    tertiaryTextColor: text,
    tertiaryBorderColor: border,
    mainBkg: accentSoft,
    nodeBorder: accent,
    clusterBkg: bgSide,
    clusterBorder: border,
    lineColor: muted,
    textColor: text,
    titleColor: text,
    edgeLabelBackground: bg,
    actorBkg: accentSoft,
    actorBorder: accent,
    actorTextColor: text,
    actorLineColor: border,
    signalColor: text,
    signalTextColor: text,
    noteBkgColor: bgSoft,
    noteBorderColor: border,
    noteTextColor: text,
  }
}

/** Mermaid is large: loaded the first time a note has a diagram. */
async function renderMermaid(box: HTMLElement, source: string) {
  box.dataset.mermaidSource = source
  watchMermaidTheme()
  try {
    const { default: mermaid } = await import('mermaid')
    const printLight = !!box.closest('.markdown-body[data-theme="light"]')
    const dark = !printLight && document.documentElement.dataset.theme === 'dark'
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: mermaidThemeVariables(dark),
      fontFamily: 'var(--font-text)',
    })
    const { svg } = await mermaid.render(`mermaid-${++mermaidId}`, source)
    const stage = document.createElement('div')
    stage.className = 'mermaid-stage'
    stage.innerHTML = svg
    for (const node of stage.querySelectorAll<SVGElement>('.internal-link')) {
      node.style.cursor = 'pointer'
      node.addEventListener('click', (e) => {
        e.stopPropagation()
        const target = (node.getAttribute('data-href') ?? node.textContent ?? '').trim()
        if (target) openLinkHandler?.(target)
      })
    }
    if (printLight) {
      box.classList.remove('is-wide')
      box.replaceChildren(stage)
      return
    }
    let scale = 1
    let txPos = 0
    let tyPos = 0
    let pan = false
    let sx = 0
    let sy = 0
    const apply = () => {
      stage.style.transform = `translate(${txPos}px, ${tyPos}px) scale(${scale})`
    }
    const bar = document.createElement('div')
    bar.className = 'mermaid-controls'
    const btn = (content: string | SVGElement, title: string, onClick: () => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.append(content)
      b.title = title
      b.setAttribute('aria-label', title)
      b.onmousedown = (e) => e.stopPropagation()
      b.onclick = (e) => (e.stopPropagation(), onClick())
      return b
    }
    const wideBtn = btn('', '', () => syncWide(toggleWideMermaid(source)))
    const syncWide = (wide: boolean) => {
      box.classList.toggle('is-wide', wide)
      const label = wide ? tx('По ширине текста') : tx('На всю ширину')
      wideBtn.title = label
      wideBtn.setAttribute('aria-label', label)
      wideBtn.setAttribute('aria-pressed', String(wide))
      wideBtn.replaceChildren(createElement(wide ? Minimize2 : Maximize2, { width: 13, height: 13, 'stroke-width': 2 }))
    }
    syncWide(isWideMermaid(source))
    bar.append(
      btn(createElement(ZoomOut, { width: 13, height: 13, 'stroke-width': 2 }), tx('Уменьшить'), () => ((scale = Math.max(0.4, scale / 1.2)), apply())),
      btn('100%', tx('Сбросить масштаб'), () => ((scale = 1), (txPos = 0), (tyPos = 0), apply())),
      btn(createElement(ZoomIn, { width: 13, height: 13, 'stroke-width': 2 }), tx('Увеличить'), () => ((scale = Math.min(4, scale * 1.2)), apply())),
      wideBtn,
    )
    const viewport = document.createElement('div')
    viewport.className = 'mermaid-viewport'
    viewport.append(stage, bar)
    viewport.onmousedown = (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.internal-link, button')) return
      if (scale <= 1 && !e.shiftKey) return
      e.preventDefault()
      e.stopPropagation()
      pan = true
      sx = e.clientX - txPos
      sy = e.clientY - tyPos
    }
    viewport.onmousemove = (e) => {
      if (!pan) return
      txPos = e.clientX - sx
      tyPos = e.clientY - sy
      apply()
    }
    viewport.onmouseup = viewport.onmouseleave = () => {
      pan = false
    }
    viewport.onwheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      scale = Math.max(0.4, Math.min(4, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)))
      apply()
    }
    box.replaceChildren(viewport)
  } catch (e) {
    box.classList.add('is-error')
    box.textContent = tx("Ошибка в диаграмме: {0}", (e as Error).message)
  }
}

/** <img>, <audio>, <video> or a PDF frame for an attachment; size "200" or "200x100" (images), "#height=400" (PDF). */
export function mediaElement(url: string, media: 'image' | 'audio' | 'video' | 'pdf', size?: string): HTMLElement {
  if (media === 'image') {
    const img = document.createElement('img')
    img.loading = 'lazy'
    img.decoding = 'async'
    img.src = url
    img.className = 'attachment-image'
    const m = size && /^(\d+)(?:x(\d+))?$/.exec(size)
    if (m) {
      img.width = Number(m[1])
      if (m[2]) img.height = Number(m[2])
    }
    return img
  }
  if (media === 'pdf') {
    const frame = document.createElement('iframe')
    frame.src = url
    frame.className = 'attachment-pdf'
    const height = /height=(\d+)/.exec(url)?.[1]
    if (height) frame.style.height = `${height}px`
    return frame
  }
  return createMediaPlayer(url, media)
}

const UNITY_INLINE_RE = /^(?:Assets\/[\w./ -]+\.(?:cs|prefab|unity|asset|wav|ogg|mp3|shader|hlsl|cginc|mat|anim|controller|inputactions|json)|[\w.-]+\.(?:cs|prefab|unity|asset|wav|shader))(?:#L?\d+)?$/i
const GH_LINK_RE = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull|commit)\/([0-9a-f]{7,40}|\d+)(?:[#?].*)?$/i
const GH_SHORT_TOKEN_RE = /\b(gh|pr)\s*#(\d{1,7})\b/gi

function styleGhBadge(a: HTMLAnchorElement, repo: string, kind: GhItemKind, id: string, info: GhItemInfo | null | undefined, customLabel?: string) {
  a.classList.add('gh-badge')
  const state = info?.state ?? 'pending'
  a.dataset.ghState = state
  const prefix = kind === 'commit' ? '' : kind === 'pr' ? 'PR #' : '#'
  const shortId = kind === 'commit' ? id.slice(0, 7) : id
  const stateText =
    state === 'merged' ? tx('Merged') : state === 'closed' ? tx('Closed') : state === 'open' ? tx('Open') : state === 'commit' ? tx('Commit') : ''
  const baseLabel = customLabel || `${prefix}${shortId}`
  a.textContent = stateText ? `${baseLabel} · ${stateText}` : baseLabel
  if (info?.title) a.title = info.author ? `${info.title} (${info.author})` : info.title
  else a.title = `${repo} ${prefix}${shortId}`
}

/** Decorates [[unity:...]] links, inline Unity paths, and GitHub Issue/PR/Commit links/tokens with live cached statuses. */
function enhanceUnityAndGithub(root: HTMLElement) {
  const cfg = githubConfig()
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a.unity-link[data-unity-target]')) {
    const query = a.dataset.unityTarget!
    const st = checkUnityPathStatus(query)
    a.classList.add(`is-${st.status}`)
    a.title =
      st.status === 'found'
        ? st.path!
        : st.status === 'missing'
          ? tx('Файл не найден в ветке GitHub')
          : st.status === 'ambiguous'
            ? tx('Несколько совпадений ({0})', st.matches?.length ?? 0)
            : tx('Репозиторий GitHub не загружен')
    a.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      openUnityPreview(query)
    }
  }
  if (cfg) {
    // Recognize Unity paths inside inline <code> (skipping fenced <pre><code> blocks)
    for (const code of root.querySelectorAll<HTMLElement>('code')) {
      if (code.closest('pre, a, .calc-block, .keymap-box, .dialogue-box')) continue
      const raw = (code.textContent ?? '').trim()
      if (!UNITY_INLINE_RE.test(raw)) continue
      const st = checkUnityPathStatus(raw)
      code.classList.add('unity-link', 'unity-inline-code', `is-${st.status}`)
      code.dataset.unityTarget = raw
      code.title = st.status === 'found' ? `${st.path} — ${tx('клик для просмотра')}` : st.status === 'missing' ? tx('Не найден в ветке GitHub') : raw
      code.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        openUnityPreview(raw)
      }
    }
  }

  // Full GitHub issue/PR/commit URLs -> live badge
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="https://github.com/"]')) {
    if (a.closest('pre, code')) continue
    const m = GH_LINK_RE.exec(a.getAttribute('href') ?? '')
    if (!m) continue
    const repo = m[1]
    const kind: GhItemKind = m[2].toLowerCase() === 'pull' ? 'pr' : m[2].toLowerCase() === 'commit' ? 'commit' : 'issue'
    const id = m[3]
    const info = getGhItemCached(repo, kind, id)
    const href = a.getAttribute('href') ?? ''
    const existingText = (a.textContent ?? '').trim()
    const customLabel = existingText && existingText !== href && !existingText.startsWith('https://github.com/') ? existingText : undefined
    styleGhBadge(a, repo, kind, id, info, customLabel)
  }

  // Explicit gh#123 / PR#123 tokens in prose when vault has githubRepo configured
  if (!cfg) return
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let cur = walker.nextNode()
  while (cur) {
    const parent = cur.parentElement
    if (parent && !parent.closest('a, code, pre, script, style, button, input, .calc-block, .keymap-box, .dialogue-box') && GH_SHORT_TOKEN_RE.test(cur.textContent ?? '')) {
      nodes.push(cur as Text)
    }
    GH_SHORT_TOKEN_RE.lastIndex = 0
    cur = walker.nextNode()
  }
  for (const node of nodes) {
    const text = node.textContent ?? ''
    const frag = document.createDocumentFragment()
    let last = 0
    GH_SHORT_TOKEN_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = GH_SHORT_TOKEN_RE.exec(text))) {
      if (m.index > last) frag.append(text.slice(last, m.index))
      const kind: GhItemKind = m[1].toLowerCase() === 'pr' ? 'pr' : 'issue'
      const id = m[2]
      const info = getGhItemCached(cfg.repo, kind, id)
      const a = document.createElement('a')
      a.href = info?.url ?? `https://github.com/${cfg.repo}/${kind === 'pr' ? 'pull' : 'issues'}/${id}`
      styleGhBadge(a, cfg.repo, kind, id, info)
      frag.append(a)
      last = m.index + m[0].length
    }
    if (last < text.length) frag.append(text.slice(last))
    node.replaceWith(frag)
  }
}
