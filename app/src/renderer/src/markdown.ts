// Markdown -> HTML for Reading view and for blocks rendered inside Live Preview (tables, callouts).
import DOMPurify from 'dompurify'
import { Bug, Check, CircleCheck, CircleHelp, ClipboardList, createElement, Flame, type IconNode, Info, List, Pencil, Quote, TriangleAlert, X, Zap } from 'lucide'
import MarkdownIt from 'markdown-it'
import footnote from 'markdown-it-footnote'
import mark from 'markdown-it-mark'
import './markdown-extra.css'
import { findInlineMath, renderMath } from './math'
import { renderSettings } from './renderSettings'
import { colorHighlights, embedFrameUrl } from './syntaxExtras'
import { tx } from './i18n.ts'

// breaks: Obsidian keeps single line breaks by default (renderMarkdown follows the "strict line breaks" setting)
const md = new MarkdownIt({ html: true, linkify: true, breaks: true }).use(mark).use(footnote)

// ![](https://youtube…) / Vimeo / a tweet: the player instead of a picture; ![](x.png#invert) inverts in the dark theme
const renderImage = md.renderer.rules.image!
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const src = String(tokens[idx].attrGet('src') ?? '')
  const frame = embedFrameUrl(src)
  if (frame) return `<iframe class="embed-frame embed-${frame.kind}" src="${md.utils.escapeHtml(frame.url)}" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
  if (/#invert$/.test(src)) tokens[idx].attrJoin('class', 'invert')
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
    const [target, alias] = inner.split('|')
    const token = state.push('wikilink', '', 0)
    token.meta = { target: target.trim(), text: (alias ?? target).trim(), embed }
  }
  state.pos = close + 2
  return true
})
md.renderer.rules.wikilink = (tokens, idx) => {
  const { target, text, embed } = tokens[idx].meta as { target: string; text: string; embed: boolean }
  const t = md.utils.escapeHtml(target)
  const size = /^\d+(x\d+)?$/.test(text) && text !== target ? ` data-size="${text}"` : '' // ![[image.png|200x100]]
  return embed ? `<span class="embed" data-embed="${t}"${size}></span>` : `<a class="internal-link" data-target="${t}">${md.utils.escapeHtml(text)}</a>`
}

// %%comment%% is hidden when reading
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
    ADD_ATTR: ['data-target', 'data-line', 'allow', 'allowfullscreen', 'frameborder', 'referrerpolicy'],
  })
  if (!lineOffset) return clean
  return clean.replace(/data-line="(\d+)"/g, (_m, n) => `data-line="${Number(n) + lineOffset}"`)
}

/** A live view inside a note: an embedded base (a .base file, or the YAML of a ```base block) or canvas. */
export type WidgetSpec = { kind: 'base'; path?: string; yaml?: string; view?: string } | { kind: 'canvas'; path: string }
/** What ![[target]] shows: a note or section ("Note#Heading"), an attachment, a base or canvas; null when there is none. */
export type EmbedSource = (target: string) => { markdown: string } | { url: string; media: 'image' | 'audio' | 'video' | 'pdf' } | { widget: WidgetSpec } | null

let mountWidget: ((el: HTMLElement, spec: WidgetSpec) => void) | null = null
/** Set by the app: renders bases and canvases (React) into embeds. */
export function setWidgetMounter(mount: typeof mountWidget) {
  mountWidget = mount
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

function widget(spec: WidgetSpec): HTMLElement {
  const holder = document.createElement('div')
  holder.className = 'embed-widget'
  if (mountWidget) mountWidget(holder, spec)
  else holder.textContent = tx('Не удалось показать')
  return holder
}

/** Callouts, task checkboxes and ![[embeds]] need the DOM; call after inserting renderMarkdown's output. */
export function enhance(root: HTMLElement, embed?: EmbedSource, depth = 0) {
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
  for (const code of root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
    const lang = /language-(\S+)/.exec(code.className)?.[1] ?? ''
    const render = codeBlocks.get(lang.toLowerCase())
    if (!render) continue
    const box = document.createElement('div')
    box.className = 'code-block-rendered'
    code.parentElement!.replaceWith(box)
    try {
      render(box, code.textContent ?? '')
    } catch (e) {
      box.classList.add('is-error')
      box.textContent = tx("Ошибка в блоке {0}: {1}", lang, (e as Error).message)
    }
  }
  // ![alt](image.png) pointing into the vault
  for (const img of root.querySelectorAll<HTMLImageElement>('img[src]')) {
    const src = img.getAttribute('src')!
    if (/#invert$/.test(src)) img.classList.add('invert')
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || !embed) continue
    let target = src
    try {
      target = decodeURIComponent(src)
    } catch {
      // keep as written
    }
    const source = embed(target)
    if (source && 'url' in source) img.src = source.url
  }
  const callouts: HTMLElement[] = []
  for (const quote of root.querySelectorAll('blockquote')) {
    const first = quote.firstElementChild
    const head = first?.firstChild
    if (!first || head?.nodeType !== Node.TEXT_NODE) continue
    const m = /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)\n?/.exec(head.textContent!)
    if (!m) continue
    const raw = m[1].toLowerCase()
    const type = CALLOUT_TYPES.has(raw) ? raw : (CALLOUT_ALIASES[raw] ?? raw) // unknown: own name, styled as note unless CSS says otherwise
    head.textContent = head.textContent!.slice(m[0].length)
    if (!head.textContent && head.nextSibling?.nodeName === 'BR') head.nextSibling.remove() // line break after the title
    const callout = document.createElement(m[2] ? 'details' : 'div')
    callout.className = 'callout'
    callout.dataset.callout = type
    if (m[2] !== '-') callout.setAttribute('open', '')
    const title = document.createElement(m[2] ? 'summary' : 'div')
    title.className = 'callout-title'
    title.append(calloutIcon(CALLOUT_ICONS[type] ?? Pencil), m[3] || raw[0].toUpperCase() + raw.slice(1))
    const content = document.createElement('div')
    content.className = 'callout-content'
    content.append(...quote.childNodes)
    if (!first.textContent!.trim()) first.remove()
    callout.append(title, content)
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
    const text = li.firstChild?.nodeType === Node.TEXT_NODE ? li.firstChild : li.firstElementChild?.firstChild
    const m = text && /^\[(.)\] /.exec(text.textContent ?? '')
    if (!text || !m) continue
    text.textContent = text.textContent!.slice(4)
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'task-checkbox'
    box.checked = m[1] !== ' '
    li.classList.add('task-item')
    if (box.checked) li.classList.add('is-checked')
    li.prepend(box)
  }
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
    const pascal = name.replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase())
    // shortcut: pulls every lucide icon into the bundle (needed to look one up by name); fine for a desktop app
    void import('lucide').then((lucide) => {
      const icon = (lucide as unknown as Record<string, IconNode | undefined>)[pascal]
      if (icon && Array.isArray(icon)) callout.querySelector('.callout-title > svg')?.replaceWith(calloutIcon(icon))
    })
  }
}

let mermaidId = 0
/** Mermaid is large: loaded the first time a note has a diagram. */
async function renderMermaid(box: HTMLElement, source: string) {
  try {
    const { default: mermaid } = await import('mermaid')
    const dark = document.documentElement.dataset.theme === 'dark'
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', fontFamily: 'var(--font-text)' })
    const { svg } = await mermaid.render(`mermaid-${++mermaidId}`, source)
    box.innerHTML = svg
  } catch (e) {
    box.classList.add('is-error')
    box.textContent = tx("Ошибка в диаграмме: {0}", (e as Error).message)
  }
}

/** <img>, <audio>, <video> or a PDF frame for an attachment; size "200" or "200x100" (images), "#height=400" (PDF). */
export function mediaElement(url: string, media: 'image' | 'audio' | 'video' | 'pdf', size?: string): HTMLElement {
  if (media === 'image') {
    const img = document.createElement('img')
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
  const player = document.createElement(media)
  player.src = url
  player.controls = true
  player.className = `attachment-${media}`
  return player
}
