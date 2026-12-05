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
