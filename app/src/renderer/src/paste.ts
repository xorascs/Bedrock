// Pasting HTML (from a browser, Word…) as Markdown; Ctrl+Shift+V pastes plain text.
// Files in the clipboard are left to attachmentDrop (livePreview.ts).
import { EditorView } from '@codemirror/view'
import TurndownService from 'turndown'

const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*', hr: '---' })
td.remove(['style', 'script', 'title', 'meta'])
td.addRule('strikethrough', { filter: (node) => /^(DEL|S|STRIKE)$/.test(node.nodeName), replacement: (c) => `~~${c}~~` })
td.addRule('highlight', { filter: 'mark', replacement: (c) => `==${c}==` })
td.addRule('taskBox', {
  filter: (node) => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox',
  replacement: (_c, node) => ((node as HTMLElement).hasAttribute('checked') ? '[x]' : '[ ]'),
})
// "- item" rather than turndown's "-   item", as Obsidian writes lists.
td.addRule('listItem', {
  filter: 'li',
  replacement: (c, node, o) => {
    const list = node.parentNode as HTMLElement
    const prefix = list.nodeName === 'OL' ? `${Number(list.getAttribute('start') ?? 1) + Array.prototype.indexOf.call(list.children, node)}. ` : `${o.bulletListMarker} `
    const content = c.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, '\n' + ' '.repeat(prefix.length))
    return prefix + content + (node.nextSibling && !content.endsWith('\n') ? '\n' : '')
  },
})
// GFM tables: the first row becomes the header.
td.addRule('tableSection', { filter: ['thead', 'tbody', 'tfoot'], replacement: (c) => c })
td.addRule('tableCell', { filter: ['th', 'td'], replacement: (c) => ` ${c.trim().replace(/\n+/g, ' ').replace(/\|/g, '\\|')} |` })
td.addRule('tableRow', {
  filter: 'tr',
  replacement: (c, node) => {
    let table = node.parentNode
    while (table && table.nodeName !== 'TABLE') table = table.parentNode
    const first = (table as HTMLElement | null)?.querySelector('tr') === node
    const cells = [...node.childNodes].filter((n) => n.nodeName === 'TH' || n.nodeName === 'TD').length
    return `\n|${c}` + (first ? `\n|${' --- |'.repeat(cells)}` : '')
  },
})
td.addRule('table', { filter: 'table', replacement: (c) => `\n\n${c.trim()}\n\n` })

export const htmlToMarkdown = (html: string) => td.turndown(html)

const COPY_STRIP = '.reader-fold, .code-copy-btn, .mermaid-controls, .callout-fold, .callout-title > svg, .katex-html, .bd-media-controls'
const COPY_ATTRS: Record<string, Set<string>> = {
  A: new Set(['href']),
  IMG: new Set(['src', 'alt', 'width', 'height']),
  TD: new Set(['colspan', 'rowspan']),
  TH: new Set(['colspan', 'rowspan']),
  OL: new Set(['start']),
  INPUT: new Set(['type', 'checked', 'disabled']),
  DETAILS: new Set(['open']),
}

/** Strips theme styles, classes and UI chrome from a cloned Reading Mode fragment so pasting elsewhere never drags dark backgrounds. */
export function cleanCopyElement(root: HTMLElement): void {
  for (const el of [...root.querySelectorAll(COPY_STRIP)]) el.remove()
  for (const el of [...root.querySelectorAll('*')]) {
    if (el.closest('svg, math')) continue
    const tag = el.tagName.toUpperCase()
    if (tag === 'INPUT') {
      if (el.getAttribute('type') !== 'checkbox') {
        el.remove()
        continue
      }
      if ((el as HTMLInputElement).checked) el.setAttribute('checked', '')
      else el.removeAttribute('checked')
    }
    const align = (tag === 'TD' || tag === 'TH') ? (el as HTMLElement).style?.textAlign : ''
    const allow = COPY_ATTRS[tag]
    for (const name of [...el.getAttributeNames()]) {
      if (!allow?.has(name.toLowerCase())) el.removeAttribute(name)
    }
    if (tag === 'A') {
      const href = el.getAttribute('href') ?? ''
      if (!/^(https?:|mailto:|#)/i.test(href)) el.removeAttribute('href')
    }
    if (align === 'left' || align === 'center' || align === 'right') el.setAttribute('style', `text-align:${align}`)
  }
  // Unwrap empty <span>s and href-less internal <a>s bottom-up so nested wrappers collapse cleanly.
  for (const el of [...root.querySelectorAll('span, a')].reverse()) {
    if (el.closest('svg, math')) continue
    if (el.getAttributeNames().length === 0) el.replaceWith(...el.childNodes)
  }
}

/** Copy handler for Reading Mode: writes clean semantic HTML (no computed theme background/colors) plus plain text. */
export function handleCleanCopy(e: ClipboardEvent, root: HTMLElement): void {
  if (!e.clipboardData) return
  if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"], .properties')) return
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return
  if (!root.contains(sel.anchorNode) && !root.contains(sel.focusNode)) return
  const box = document.createElement('div')
  for (let i = 0; i < sel.rangeCount; i++) box.append(sel.getRangeAt(i).cloneContents())
  cleanCopyElement(box)
  const anc = sel.rangeCount === 1 ? sel.getRangeAt(0).commonAncestorContainer : null
  const ancEl = anc && (anc.nodeType === 1 ? (anc as Element) : anc.parentElement)
  if (ancEl?.closest('pre') && !box.querySelector('pre')) {
    const code = document.createElement('code')
    code.append(...box.childNodes)
    if ((code.textContent ?? '').includes('\n')) {
      const pre = document.createElement('pre')
      pre.append(code)
      box.append(pre)
    } else {
      box.append(code)
    }
  } else if (ancEl?.closest('code') && !box.querySelector('code, pre')) {
    const code = document.createElement('code')
    code.append(...box.childNodes)
    box.append(code)
  }
  e.clipboardData.setData('text/html', box.innerHTML)
  e.clipboardData.setData('text/plain', sel.toString())
  e.preventDefault()
}

/** Converts pasted HTML unless the paste came from Ctrl+Shift+V. */
export function htmlPaste() {
  let plain = false
  return EditorView.domEventHandlers({
    keydown(e) {
      plain = (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyV'
      return false
    },
    paste(e, view) {
      const wasPlain = plain
      plain = false
      const data = e.clipboardData
      const html = data?.getData('text/html')
      if (wasPlain || !data || !html || data.files.length || view.state.readOnly) return false
      const text = htmlToMarkdown(html)
      if (!text) return false
      e.preventDefault()
      view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
      return true
    },
  })
}
