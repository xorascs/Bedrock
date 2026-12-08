// Live Preview: Markdown is shown formatted and its syntax is hidden everywhere except where the cursor is.
import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { type ChangeSpec, EditorSelection, type EditorState, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, type KeyBinding, ViewPlugin, WidgetType } from '@codemirror/view'
import { obsidianSyntax } from './obsidianSyntax'
import { diffRange } from '../../../../shared/diff.ts'
import { type MenuItem, showContextMenu } from './ContextMenu'
import { headings, stripTarget } from './links'
import { openImageLightbox } from './lightbox'
import { isLongPressSuppressed } from './mobile'
import { type LinkNote, newBlockId, noteBlocks, parseLinkQuery, searchBlocks, searchHeadings, withBlockId } from './linkSuggest'
import { applyTableFormulas } from './tableFormulas'
import { BLOCK_EDIT, type BlockEdit, locateBlockEdit } from './bases/blockEdit'
import { calcDepsKey } from './bases/calc'
import { checkUnityPathStatus, githubConfig, subscribeGithub } from './githubClient'
import { CALLOUT_TYPES, createWidgetElement, type EmbedSource, enhance, hasCodeBlock, renderMarkdown } from './markdown'
import { findInlineMath, renderMath } from './math'
import { cssClasses, focusNewProperty, isValidFrontmatter, readFrontmatter, renderProperties, withFrontmatter } from './properties'
import { onRenderChange, renderSettings } from './renderSettings'
import { embedFrameUrl, HIGHLIGHT_COLORS, highlightColor, isOpeningHighlight } from './syntaxExtras'
import * as T from './tables'
import { tx } from './i18n.ts'

export type { LinkNote } from './linkSuggest'

export type LinkHost = {
  /** Does a [[target]] point at an existing note? */
  exists: (target: string) => boolean
  /** Follow an internal link (creates the note when missing). */
  open: (target: string) => void
  /** Note names offered after typing [[. */
  names: () => string[]
  /** What ![[target]] shows. */
  embed: EmbedSource
  /** Saves a pasted or dropped file as an attachment; returns the name to link with, or null when it can't be one. */
  saveAttachment: (name: string, bytes: Uint8Array) => Promise<string | null>
  /** Notes with text and aliases: [[ completion of aliases, headings and blocks of other notes. */
  notes?: () => LinkNote[]
  /** Edits one line (0-based) of another note: gives a block its ^id. */
  editLine?: (id: string, line: number, edit: (text: string) => string) => void
  /** The formatted link for a file (by id) dragged from the file tree. */
  fileLink?: (id: string) => string | null
  /** Formats a link to `target` respecting linkFormat & useWikilinks. */
  formatLink?: (target: string, alias?: string, sub?: string) => string
  /** A date property was clicked: open that day's daily note. */
  openDate?: (date: string) => void
}

export { obsidianSyntax }

// --- widgets ---

class CheckboxWidget extends WidgetType {
  constructor(readonly status: string) {
    super()
  }
  eq(other: CheckboxWidget) {
    return other.status === this.status
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'task-checkbox'
    box.dataset.task = this.status
    box.checked = this.status !== ' '
    box.onmousedown = (e) => e.preventDefault()
    box.onclick = () => {
      const at = view.posAtDOM(box) + 1 // the character between [ ]
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.status !== ' ' ? ' ' : 'x' } })
    }
    return box
  }
  ignoreEvent() {
    return true
  }
}

class TextWidget extends WidgetType {
  constructor(readonly text: string, readonly className: string) {
    super()
  }
  eq(other: TextWidget) {
    return other.text === this.text && other.className === this.className
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = this.className
    span.textContent = this.text
    return span
  }
}

/** A formula, rendered until the cursor goes in (a click puts it there). */
class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean, readonly indentCols = 0) {
    super()
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display && other.indentCols === this.indentCols
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-math math-block' : 'cm-math'
    if (this.display && this.indentCols > 0) el.style.marginLeft = `${this.indentCols}ch`
    el.innerHTML = renderMath(this.tex, this.display)
    return el
  }
}

/** Attaches bottom-right corner drag resize to an image inside Live Preview; writes `|width` back to Markdown. */
function attachImageResize(wrap: HTMLElement, img: HTMLImageElement, view: EditorView, onCommit: (width: number) => void) {
  const handle = document.createElement('span')
  handle.className = 'cm-img-resize'
  handle.title = tx('Потяните, чтобы изменить размер')
  handle.onmousedown = (e) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startW = img.getBoundingClientRect().width || img.naturalWidth || 200
    let lastW = Math.round(startW)
    const move = (ev: MouseEvent) => {
      lastW = Math.max(40, Math.round(startW + (ev.clientX - startX)))
      img.style.width = `${lastW}px`
      img.style.height = 'auto'
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      if (Math.abs(lastW - startW) >= 4) onCommit(lastW)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  wrap.append(handle)
  img.style.cursor = 'zoom-in'
  img.onclick = (e) => {
    e.stopPropagation()
    openImageLightbox(img.currentSrc || img.src, img.alt)
  }
  void view
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly rawSrc: string) {
    super()
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.rawSrc === this.rawSrc
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'cm-img-wrap'
    const img = document.createElement('img')
    img.className = /#invert$/.test(this.src) ? 'cm-image invert' : 'cm-image'
    img.src = this.src
    const parts = this.alt.split('|')
    const last = parts.length > 1 ? parts[parts.length - 1].trim() : ''
    const m = /^(\d+)(?:x(\d+))?$/.exec(last)
    const altText = m ? parts.slice(0, -1).join('|').trim() : this.alt
    img.alt = altText
    if (m) {
      img.width = Number(m[1])
      if (m[2]) img.height = Number(m[2])
    }
    wrap.append(img)
    attachImageResize(wrap, img, view, (w) => {
      const from = view.posAtDOM(wrap)
      const line = view.state.doc.lineAt(from)
      const orig = `![${this.alt}](${this.rawSrc})`
      const idx = line.text.indexOf(orig, Math.max(0, from - line.from - 2))
      if (idx < 0) return
      const next = `![${altText ? `${altText}|${w}` : String(w)}](${this.rawSrc})`
      view.dispatch({ changes: { from: line.from + idx, to: line.from + idx + orig.length, insert: next } })
    })
    return wrap
  }
  ignoreEvent() {
    return true
  }
}

/** ![](youtube / vimeo / tweet URL): the player, sandboxed like any frame from a note. */
class FrameWidget extends WidgetType {
  constructor(readonly url: string, readonly kind: string) {
    super()
  }
  eq(other: FrameWidget) {
    return other.url === this.url
  }
  toDOM() {
    const frame = document.createElement('iframe')
    frame.className = `embed-frame embed-${this.kind}`
    frame.src = this.url
    frame.allowFullscreen = true
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups')
    return frame
  }
}

/** [^1] and ^[inline]: a superscript number; hovering shows the footnote's text. */
class FootnoteWidget extends WidgetType {
  constructor(readonly n: number, readonly text: string) {
    super()
  }
  eq(other: FootnoteWidget) {
    return other.n === this.n && other.text === this.text
  }
  toDOM() {
    const sup = document.createElement('sup')
    sup.className = 'cm-footnote'
    sup.textContent = `[${this.n}]`
    sup.title = this.text
    return sup
  }
}

/** The colour of ==🔴text== while the cursor is in it (the emoji itself is hidden otherwise). */
class SwatchWidget extends WidgetType {
  constructor(readonly color: string) {
    super()
  }
  eq(other: SwatchWidget) {
    return other.color === this.color
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = `cm-swatch hl-${this.color}`
    return span
  }
}

/** Next cell to open in the interactive table editor after a Tab/Enter commit re-renders the widget. */
let pendingTableCell: { from: number; row: number; col: number } | null = null

/** Visual column width of leading whitespace `s`. */
function indentColumns(s: string, tabSize: number): number {
  let col = 0
  for (const ch of s) col = ch === '\t' ? col + tabSize - (col % tabSize) : col + 1
  return col
}

/** Length of leading whitespace on `line` covering up to `cols` visual columns. */
function indentPrefixLength(line: string, cols: number, tabSize: number): number {
  let i = 0
  let col = 0
  while (i < line.length && col < cols && (line[i] === ' ' || line[i] === '\t')) {
    col = line[i] === '\t' ? col + tabSize - (col % tabSize) : col + 1
    i++
  }
  return i
}

/** Strips up to `cols` columns of leading indentation from every line of a nested block. */
function dedentBlock(text: string, cols: number, tabSize: number): string {
  return cols ? text.split('\n').map((l) => l.slice(indentPrefixLength(l, cols, tabSize))).join('\n') : text
}

/** Re-applies `indent` to every line when writing an edited nested table back into a list item. */
const reindentBlock = (text: string, indent: string) => (indent ? text.split('\n').map((l) => indent + l).join('\n') : text)

/** Tables and callouts: rendered like Reading view until the cursor goes in (tables stay editable inline). */
class RenderedWidget extends WidgetType {
  constructor(readonly source: string, readonly host: LinkHost, readonly indent = '', readonly indentCols = 0, readonly depKey = '') {
    super()
  }
  eq(other: RenderedWidget) {
    return other.source === this.source && other.indent === this.indent && other.indentCols === this.indentCols && other.depKey === this.depKey
  }
  toDOM(view: EditorView) {
    const div = document.createElement('div')
    div.className = 'cm-rendered markdown-body'
    if (this.indentCols > 0) div.style.marginLeft = `${this.indentCols}ch`
    const dedented = dedentBlock(this.source, this.indentCols, view.state.tabSize)
    div.innerHTML = renderMarkdown(dedented)
    enhance(div, this.host.embed)
    const tableEl = div.querySelector<HTMLTableElement>(':scope > table')
    const parsedTable = tableEl ? T.parseTable(dedented) : null
    if (tableEl && parsedTable) {
      if (view.state.readOnly) {
        for (const box of tableEl.querySelectorAll<HTMLInputElement>('input.task-checkbox')) box.disabled = true
      } else {
        this.enhanceTable(div, tableEl, parsedTable, view)
      }
    }
    div.oncontextmenu = (e) => {
      const target = e.target as HTMLElement
      if (target.closest('.embed')) return
      const from = view.posAtDOM(div)
      if (view.state.sliceDoc(from, from + this.source.length) !== this.source) return // changed meanwhile
      const cell = target.closest<HTMLTableCellElement>('td, th')
      const table = cell && T.parseTable(dedented)
      if (cell && table) return showContextMenu(e, tableMenu(view, from, this.source.length, table, (cell.parentElement as HTMLTableRowElement).rowIndex, cell.cellIndex, this.indent))
      const callout = target.closest<HTMLElement>('.callout')
      if (callout) showContextMenu(e, calloutMenu(view, from, this.source, [...div.querySelectorAll('.callout')].indexOf(callout)))
    }
    // A calc slider released: one line of this block changes (if the block is still what we rendered).
    div.addEventListener(BLOCK_EDIT, (e) => {
      const from = view.posAtDOM(div)
      if (view.state.readOnly || view.state.sliceDoc(from, from + this.source.length) !== this.source) return
      const at = locateBlockEdit(this.source, (e as CustomEvent<BlockEdit>).detail)
      if (at) view.dispatch({ changes: { from: from + at.from, to: from + at.to, insert: at.insert } })
    })
    div.onmousedown = (e) => {
      const target = e.target as HTMLElement
      if (target.closest('.embed-widget, .bd-media, .cm-table-editor, .mermaid-viewport, .calc-sliders, .calc-actions, .dialogue-box, .block-actions, input, button, details')) return
      const link = target.closest<HTMLElement>('a.internal-link')
      if (link) return this.host.open(link.dataset.target!)
      if (target.closest('a, summary')) return
      e.preventDefault()
      view.dispatch({ selection: { anchor: view.posAtDOM(div) } })
      view.focus()
    }
    return div
  }
  private enhanceTable(div: HTMLElement, tableEl: HTMLTableElement, table: T.Table, view: EditorView) {
    const wrap = document.createElement('div')
    wrap.className = 'cm-table-editor'
    tableEl.replaceWith(wrap)
    wrap.append(tableEl)

    const applyTable = (next: T.Table, focusCell?: { row: number; col: number }) => {
      const from = view.posAtDOM(div)
      if (view.state.sliceDoc(from, from + this.source.length) !== this.source) return
      if (focusCell) pendingTableCell = { from, ...focusCell }
      view.dispatch({ changes: { from, to: from + this.source.length, insert: reindentBlock(T.formatTable(next), this.indent) } })
    }

    const openCell = (cell: HTMLTableCellElement, row: number, col: number) => {
      if (cell.querySelector('input.cm-table-input')) return
      const orig = table.rows[row]?.[col] ?? ''
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'cm-table-input'
      input.value = orig
      cell.replaceChildren(input)
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
      let done = false
      const finish = (commit: boolean, move?: { row: number; col: number; addRow?: boolean }) => {
        if (done) return
        done = true
        let nextTable = commit && input.value !== orig ? T.setCell(table, row, col, input.value) : table
        if (move?.addRow) nextTable = T.insertRow(nextTable, nextTable.rows.length)
        if (nextTable !== table) {
          applyTable(nextTable, move ? { row: move.row, col: move.col } : undefined)
        } else {
          // Restore rendered HTML for this cell when unchanged
          cell.innerHTML = renderMarkdown(orig).replace(/^<p>([\s\S]*)<\/p>\s*$/, '$1')
          enhance(cell, this.host.embed)
          applyTableFormulas(tableEl) // the restored cell may hold "=…"; the others already show results, which is what its refs need
          if (move) {
            const tr = tableEl.rows[move.row]
            const targetCell = tr?.cells[move.col]
            if (targetCell) openCell(targetCell, move.row, move.col)
          }
        }
      }
      input.onkeydown = (ev) => {
        ev.stopPropagation()
        if (ev.key === 'Escape') {
          ev.preventDefault()
          finish(false)
        } else if (ev.key === 'Tab') {
          ev.preventDefault()
          const cols = table.align.length
          const idx = row * cols + col + (ev.shiftKey ? -1 : 1)
          if (idx < 0) return finish(true)
          const nr = Math.floor(idx / cols)
          const nc = idx % cols
          finish(true, { row: nr, col: nc, addRow: nr >= table.rows.length })
        } else if (ev.key === 'Enter') {
          ev.preventDefault()
          const nr = row + 1
          finish(true, { row: nr, col, addRow: nr >= table.rows.length })
        }
      }
      input.onblur = () => finish(true)
    }

    tableEl.onclick = (e) => {
      const target = e.target as HTMLElement
      if (target.matches('input.task-checkbox')) {
        e.stopPropagation()
        const td = target.closest<HTMLTableCellElement>('td[data-line][data-col], th[data-line][data-col]')
        if (!td) return
        const from = view.posAtDOM(div)
        if (view.state.sliceDoc(from, from + this.source.length) !== this.source) return
        const lineIdx = Number(td.dataset.line)
        const lines = this.source.split('\n')
        const found = T.findTableTaskOffset(lines[lineIdx] ?? '', Number(td.dataset.col), Number(target.dataset.taskIndex ?? 0))
        if (!found) return
        const lineStart = lines.slice(0, lineIdx).reduce((n, l) => n + l.length + 1, 0)
        const at = from + lineStart + found.offset
        view.dispatch({ changes: { from: at, to: at + 1, insert: found.status === ' ' ? 'x' : ' ' } })
        return
      }
      if (target.closest('a, input')) return
      const cell = target.closest<HTMLTableCellElement>('td, th')
      if (!cell) return
      e.stopPropagation()
      openCell(cell, (cell.parentElement as HTMLTableRowElement).rowIndex, cell.cellIndex)
    }

    const addCol = document.createElement('button')
    addCol.type = 'button'
    addCol.className = 'cm-table-add cm-table-add-col'
    addCol.textContent = '+'
    addCol.title = tx('Добавить столбец')
    addCol.onclick = (e) => (e.stopPropagation(), applyTable(T.insertColumn(table, table.align.length), { row: 0, col: table.align.length }))

    const addRow = document.createElement('button')
    addRow.type = 'button'
    addRow.className = 'cm-table-add cm-table-add-row'
    addRow.textContent = '+'
    addRow.title = tx('Добавить строку')
    addRow.onclick = (e) => (e.stopPropagation(), applyTable(T.insertRow(table, table.rows.length), { row: table.rows.length, col: 0 }))

    const editRaw = document.createElement('button')
    editRaw.type = 'button'
    editRaw.className = 'cm-table-raw'
    editRaw.textContent = '<>'
    editRaw.title = tx('Править исходный Markdown таблицы')
    editRaw.onclick = (e) => {
      e.stopPropagation()
      view.dispatch({ selection: { anchor: view.posAtDOM(div) } })
      view.focus()
    }

    wrap.append(addCol, addRow, editRaw)

    if (pendingTableCell) {
      const want = pendingTableCell
      requestAnimationFrame(() => {
        if (!div.isConnected || pendingTableCell !== want) return
        if (Math.abs(view.posAtDOM(div) - want.from) <= 4) {
          pendingTableCell = null
          const cell = tableEl.rows[want.row]?.cells[want.col]
          if (cell) openCell(cell, want.row, want.col)
        }
      })
    }
  }
  ignoreEvent() {
    return true
  }
}

/** ![[Note]] / ![[Note#Heading]]: live editable note/section embed, media, or missing placeholder until the cursor comes in. */
class EmbedWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly size: string,
    readonly markdown: string | null,
    readonly host: LinkHost,
    readonly noteEmbed: { id: string; sub: string } | null = null,
  ) {
    super()
  }
  eq(other: EmbedWidget) {
    return (
      other.target === this.target &&
      other.size === this.size &&
      other.markdown === this.markdown &&
      other.noteEmbed?.id === this.noteEmbed?.id &&
      other.noteEmbed?.sub === this.noteEmbed?.sub
    )
  }
  toDOM(view: EditorView) {
    const div = document.createElement('div')
    div.className = 'cm-rendered cm-embed markdown-body'
    if (this.noteEmbed) {
      const mounted = createWidgetElement({
        kind: 'note',
        id: this.noteEmbed.id,
        target: this.target,
        sub: this.noteEmbed.sub,
        onEditRaw: () => {
          view.dispatch({ selection: { anchor: view.posAtDOM(div) } })
          view.focus()
        },
      })
      if (mounted) {
        div.append(mounted)
        return div
      }
    }
    div.innerHTML = renderMarkdown(`![[${this.target}${this.size ? `|${this.size}` : ''}]]`)
    enhance(div, this.host.embed)
    const img = div.querySelector<HTMLImageElement>('img.attachment-image')
    if (img) {
      const wrap = document.createElement('span')
      wrap.className = 'cm-img-wrap'
      img.replaceWith(wrap)
      wrap.append(img)
      attachImageResize(wrap, img, view, (w) => {
        const from = view.posAtDOM(div)
        const line = view.state.doc.lineAt(from)
        const orig = `![[${this.target}${this.size ? `|${this.size}` : ''}]]`
        const idx = line.text.indexOf(orig)
        if (idx < 0) return
        view.dispatch({ changes: { from: line.from + idx, to: line.from + idx + orig.length, insert: `![[${this.target}|${w}]]` } })
      })
    }
    div.onmousedown = (e) => {
      const target = e.target as HTMLElement
      if (target.closest('.embed-widget, .bd-media, .cm-img-resize, img.attachment-image')) return // embedded base/canvas, media player, or image lightbox/resize
      const link = target.closest<HTMLElement>('a.internal-link')
      if (link) return void (e.preventDefault(), this.host.open(link.dataset.target!))
      if (target.closest('a, summary')) return
      e.preventDefault()
      view.dispatch({ selection: { anchor: view.posAtDOM(div) } })
      view.focus()
    }
    return div
  }
  ignoreEvent() {
    return true
  }
}

/** Right-click on a rendered table: edits the table's Markdown (row 0 is the header). */
function tableMenu(view: EditorView, from: number, length: number, table: T.Table, row: number, col: number, indent = ''): MenuItem[] {
  const put = (next: T.Table | null) => view.dispatch({ changes: { from, to: from + length, insert: next ? reindentBlock(T.formatTable(next), indent) : '' } })
  const body = row > 0
  const last = table.rows.length - 1
  const cols = table.align.length
  const align = (a: T.Align, label: string): MenuItem => ({ label: table.align[col] === a ? `${label} ✓` : label, run: () => put(T.alignColumn(table, col, a)) })
  return [
    { label: tx('Добавить строку выше'), disabled: !body, run: () => put(T.insertRow(table, row)) },
    { label: tx('Добавить строку ниже'), run: () => put(T.insertRow(table, row + 1)) },
    { label: tx('Переместить строку вверх'), disabled: row < 2, run: () => put(T.moveRow(table, row, -1)) },
    { label: tx('Переместить строку вниз'), disabled: !body || row === last, run: () => put(T.moveRow(table, row, 1)) },
    { label: tx('Удалить строку'), disabled: !body, run: () => put(T.deleteRow(table, row)) },
    { separator: true },
    { label: tx('Добавить столбец слева'), run: () => put(T.insertColumn(table, col)) },
    { label: tx('Добавить столбец справа'), run: () => put(T.insertColumn(table, col + 1)) },
    { label: tx('Переместить столбец влево'), disabled: col === 0, run: () => put(T.moveColumn(table, col, -1)) },
    { label: tx('Переместить столбец вправо'), disabled: col === cols - 1, run: () => put(T.moveColumn(table, col, 1)) },
    { label: tx('Удалить столбец'), disabled: cols < 2, run: () => put(T.deleteColumn(table, col)) },
    { separator: true },
    { label: tx('Сортировать по возрастанию'), run: () => put(T.sortRows(table, col, 'asc')) },
    { label: tx('Сортировать по убыванию'), run: () => put(T.sortRows(table, col, 'desc')) },
    { label: tx('Выравнивание столбца'), submenu: [align('left', tx('По левому краю')), align('center', tx('По центру')), align('right', tx('По правому краю')), { separator: true }, align(null, tx('Сбросить выравнивание'))] },
    { separator: true },
    { label: tx('Удалить таблицу'), danger: true, run: () => put(null) },
  ]
}

const CALLOUT_LINE = /^([ \t]*(?:>\s*)+)\[!([\w-]+)\]/

/** Right-click on a rendered callout: change its type (the `index`-th callout of the block, nested ones counted). */
function calloutMenu(view: EditorView, from: number, source: string, index: number): MenuItem[] {
  let at = from
  const heads: { pos: number; prefix: number; type: string }[] = []
  for (const line of source.split('\n')) {
    const m = CALLOUT_LINE.exec(line)
    if (m) heads.push({ pos: at, prefix: m[1].length, type: m[2] })
    at += line.length + 1
  }
  const head = heads[index]
  if (!head) return []
  const start = head.pos + head.prefix + 2 // after "[!"
  return [...CALLOUT_TYPES].map((type) => ({
    label: type === head.type.toLowerCase() ? `${type} ✓` : type,
    run: () => view.dispatch({ changes: { from: start, to: start + head.type.length, insert: type } }),
  }))
}

let propertiesNonce = 0

class PropertiesWidget extends WidgetType {
  constructor(readonly yaml: string, readonly nonce: number, readonly host: LinkHost) {
    super()
  }
  eq(other: PropertiesWidget) {
    return other.yaml === this.yaml && other.nonce === this.nonce
  }
  toDOM(view: EditorView) {
    const panel = renderProperties(
      this.yaml,
      (yaml) => {
        const text = view.state.doc.toString()
        view.dispatch({ changes: diffRange(text, withFrontmatter(text, yaml)) }) // minimal change: keeps colleagues' edits
      },
      {
        openDate: this.host.openDate,
        leave: () => {
          view.dispatch({ selection: { anchor: readFrontmatter(view.state.doc.toString())?.end ?? 0 } })
          view.focus()
        },
      },
    )
    return panel ?? document.createElement('div')
  }
  ignoreEvent() {
    return true
  }
}

// --- decorations ---

const refresh = StateEffect.define<null>()
const hide = Decoration.replace({})
const mark = (className: string) => Decoration.mark({ class: className })
const lineClass = (className: string) => Decoration.line({ class: className })

function build(state: EditorState, host: LinkHost): DecorationSet {
  const doc = state.doc
  const out: Range<Decoration>[] = []
  const touched = (from: number, to: number) => state.selection.ranges.some((r) => r.from <= to && r.to >= from)
  const lineTouched = (pos: number) => {
    const l = doc.lineAt(pos)
    return touched(l.from, l.to)
  }
  /** Matches a block occupying full lines, optionally preceded by pure list indentation. */
  const indentedBlock = (from: number, to: number): { lineFrom: number; indent: string; cols: number } | null => {
    const first = doc.lineAt(from)
    if (doc.lineAt(to).to !== to) return null
    const indent = doc.sliceString(first.from, from)
    if (!/^[ \t]*$/.test(indent)) return null
    return { lineFrom: first.from, indent, cols: indentColumns(indent, state.tabSize) }
  }
  const add = (deco: Decoration, from: number, to: number) => {
    if (to > from) out.push(deco.range(from, to)) // empty mark ranges are not allowed
  }
  const hideWithSpace = (from: number, to: number) => out.push(hide.range(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to))

  const fm = readFrontmatter(doc.sliceString(0, Math.min(doc.length, 50_000)))
  const fmEnd = fm?.end ?? 0
  const propertiesMode = renderSettings().propertiesMode
  if (fm && propertiesMode !== 'source' && !touched(0, fmEnd - 1) && isValidFrontmatter(fm.yaml)) { // fmEnd is already the next line
    const to = doc.sliceString(fmEnd - 1, fmEnd) === '\n' ? fmEnd - 1 : fmEnd
    const widget = propertiesMode === 'hidden' ? undefined : new PropertiesWidget(fm.yaml, propertiesNonce, host)
    out.push(Decoration.replace({ widget, block: true }).range(0, to))
  }
  // Footnotes: numbered in order of first appearance (as reading view does); definitions read when first needed.
  const footnoteNumbers = new Map<string, number>()
  let footnoteDefs: Map<string, string> | null = null
  const footnoteText = (id: string) => {
    footnoteDefs ??= new Map([...doc.toString().matchAll(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/gm)].map((m) => [m[1], m[2]]))
    return footnoteDefs.get(id) ?? tx('Сноска не найдена')
  }

  syntaxTree(state).iterate({
    enter(node) {
      const { from, to, name } = node
      if (from < fmEnd) return to > fmEnd // frontmatter is the properties panel
      switch (name) {
        case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3':
        case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
          out.push(lineClass(`cm-h cm-h${name.slice(-1)}`).range(doc.lineAt(from).from))
          break
        case 'SetextHeading1': case 'SetextHeading2':
          out.push(lineClass(`cm-h cm-h${name.slice(-1)}`).range(doc.lineAt(from).from))
          break
        case 'HeaderMark': {
          const heading = node.node.parent!
          if (heading.name.startsWith('ATX') && !touched(heading.from, heading.to)) hideWithSpace(from, to)
          break
        }
        case 'Emphasis': add(mark('cm-em'), from, to); break
        case 'StrongEmphasis': add(mark('cm-strong'), from, to); break
        case 'Strikethrough': add(mark('cm-strike'), from, to); break
        case 'Highlight': {
          const color = highlightColor(doc.sliceString(from + 2, from + 4))
          add(mark(color ? `cm-highlight hl-${color.color}` : 'cm-highlight'), from, to)
          if (!color) break
          const emojiEnd = from + 2 + color.emoji.length
          if (touched(from, to)) out.push(Decoration.replace({ widget: new SwatchWidget(color.color) }).range(from + 2, emojiEnd))
          else out.push(hide.range(from + 2, doc.sliceString(emojiEnd, emojiEnd + 1) === ' ' ? emojiEnd + 1 : emojiEnd))
          break
        }
        case 'FootnoteRef': {
          const id = doc.sliceString(from + 2, to - 1)
          const line = doc.lineAt(from)
          if (from === line.from && doc.sliceString(to, to + 1) === ':') {
            add(mark('cm-footnote-label'), from, to) // the definition [^1]: text
            break
          }
          if (!footnoteNumbers.has(id)) footnoteNumbers.set(id, footnoteNumbers.size + 1)
          if (!touched(from, to)) out.push(Decoration.replace({ widget: new FootnoteWidget(footnoteNumbers.get(id)!, footnoteText(id)) }).range(from, to))
          break
        }
        case 'InlineFootnote': {
          const n = footnoteNumbers.size + 1
          footnoteNumbers.set(`^inline${from}`, n)
          if (!touched(from, to)) out.push(Decoration.replace({ widget: new FootnoteWidget(n, doc.sliceString(from + 2, to - 1)) }).range(from, to))
          return false
        }
        case 'InlineCode': add(mark('cm-inline-code'), from, to); break
        case 'ObsTag': add(mark('cm-tag'), from, to); break
        case 'ObsComment':
        case 'BlockComment':
          add(mark('cm-comment'), from, to)
          return false
        case 'Comment':
        case 'CommentBlock':
          if (!touched(from, to)) out.push(hide.range(from, to))
          else add(mark('cm-comment'), from, to)
          return false
        case 'EmphasisMark': case 'StrikethroughMark': case 'HighlightMark': {
          const parent = node.node.parent!
          if (!touched(parent.from, parent.to)) out.push(hide.range(from, to))
          break
        }
        case 'CodeMark': {
          const parent = node.node.parent!
          if (parent.name === 'InlineCode' && !touched(parent.from, parent.to)) out.push(hide.range(from, to))
          break
        }
        case 'WikiLink': {
          const isEmbed = doc.sliceString(from, from + 1) === '!'
          const open = from + (isEmbed ? 3 : 2)
          const close = to - 2
          const inner = doc.sliceString(open, close)
          if (isEmbed && !touched(from, to)) {
            const [full, size = ''] = inner.split('|').map((p) => p.trim())
            const source = host.embed(full)
            // Live note embeds stay mounted across edits so in-place CM6 editing never loses focus; attachments track URL changes.
            const noteEmbed = source && 'markdown' in source && source.id ? { id: source.id, sub: source.sub ?? '' } : null
            const markdown = noteEmbed ? null : source && 'markdown' in source ? source.markdown : source && 'url' in source ? source.url : null
            out.push(Decoration.replace({ widget: new EmbedWidget(full, size, markdown, host, noteEmbed) }).range(from, to))
            return false
          }
          const rawTarget = inner.split('|')[0].trim()
          const pipe = inner.indexOf('|')
          let linkClass: string
          if (/^unity:/i.test(rawTarget)) {
            const st = checkUnityPathStatus(rawTarget.slice(6).trim())
            linkClass = `cm-wikilink cm-unity-link is-${st.status}`
          } else {
            const target = stripTarget(inner)
            linkClass = host.exists(target) ? 'cm-wikilink' : 'cm-wikilink is-unresolved'
          }
          const link = Decoration.mark({
            class: linkClass,
            attributes: { 'data-target': rawTarget }, // with #heading / #^block: the hover preview shows that part
          })
          if (touched(from, to)) {
            add(link, open, close)
          } else {
            const shown = pipe >= 0 ? open + pipe + 1 : open
            out.push(hide.range(from, shown))
            add(link, shown, close)
            out.push(hide.range(close, to))
          }
          return false
        }
        case 'Link': {
          const marks = node.node.getChildren('LinkMark')
          const url = node.node.getChild('URL')
          if (marks.length < 2) break
          const textFrom = marks[0].to
          const textTo = marks[1].from
          add(Decoration.mark({ class: 'cm-link', attributes: { 'data-href': url ? doc.sliceString(url.from, url.to) : '' } }), textFrom, textTo)
          if (url && !touched(from, to)) {
            out.push(hide.range(from, textFrom))
            out.push(hide.range(textTo, to))
          }
          return false
        }
        case 'Image': {
          const url = node.node.getChild('URL')
          const src = url ? doc.sliceString(url.from, url.to) : ''
          const marks = node.node.getChildren('LinkMark')
          const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : ''
          if (touched(from, to)) return false
          const frame = embedFrameUrl(src)
          if (frame) {
            out.push(Decoration.replace({ widget: new FrameWidget(frame.url, frame.kind) }).range(from, to))
            return false
          }
          let local: string | null = null
          if (!/^[a-z][a-z0-9+.-]*:/i.test(src)) {
            const source = host.embed(safeDecode(src)) // ![alt](image.png) in the vault
            local = source && 'url' in source && source.media === 'image' ? source.url : null
            if (local && /#invert$/.test(src)) local += '#invert' // ImageWidget inverts it
          }
          const shown = local ?? (/^(https?:|data:image\/)/.test(src) ? src : null)
          if (shown) out.push(Decoration.replace({ widget: new ImageWidget(shown, alt, src) }).range(from, to))
          return false
        }
        case 'Blockquote': {
          const block = indentedBlock(from, to)
          if (block && /^>\s*\[![\w-]+\]/.test(doc.sliceString(from, from + 40)) && !touched(block.lineFrom, to)) {
            out.push(Decoration.replace({ widget: new RenderedWidget(doc.sliceString(block.lineFrom, to), host, block.indent, block.cols), block: true }).range(block.lineFrom, to))
            return false
          }
          const cols = block?.cols ?? 0
          for (let l = doc.lineAt(from); ; l = doc.line(l.number + 1)) {
            if (cols > 0 && !lineTouched(l.from)) {
              out.push(Decoration.line({ class: 'cm-quote', attributes: { style: `margin-left: ${cols}ch` } }).range(l.from))
              const p = indentPrefixLength(l.text, cols, state.tabSize)
              if (p > 0) out.push(hide.range(l.from, l.from + p))
            } else {
              out.push(lineClass('cm-quote').range(l.from))
            }
            if (l.to >= to || l.number === doc.lines) break
          }
          break
        }
        case 'QuoteMark':
          if (!lineTouched(from)) hideWithSpace(from, to)
          break
        case 'ListMark': {
          if (lineTouched(from)) break
          if (node.node.nextSibling?.name === 'Task') {
            hideWithSpace(from, to)
            break
          }
          // Arbitrary task status chars (- [/], - [-], - [?], etc.) not matched by GFM TaskMarker
          const lineEnd = doc.lineAt(from).to
          const after = doc.sliceString(to, Math.min(to + 5, lineEnd))
          const customTask = /^ \[(.)\] /.exec(after)
          if (customTask && customTask[1] !== ' ' && customTask[1].toLowerCase() !== 'x') {
            hideWithSpace(from, to)
            const boxFrom = to + 1
            const boxTo = to + 4
            if (!touched(boxFrom, boxTo)) out.push(Decoration.replace({ widget: new CheckboxWidget(customTask[1]) }).range(boxFrom, boxTo))
            if (customTask[1] === '-' && lineEnd > boxTo + 1) add(mark('cm-task-done'), boxTo + 1, lineEnd)
            break
          }
          if (node.node.parent?.parent?.name === 'BulletList') out.push(Decoration.replace({ widget: new TextWidget('•', 'cm-bullet') }).range(from, to))
          break
        }
        case 'TaskMarker': {
          const status = doc.sliceString(from + 1, from + 2)
          const checked = status !== ' '
          if (!touched(from, to)) out.push(Decoration.replace({ widget: new CheckboxWidget(status) }).range(from, to))
          const end = doc.lineAt(from).to
          if (checked && end > to + 1) add(mark('cm-task-done'), to + 1, end)
          break
        }
        case 'HorizontalRule':
          if (!lineTouched(from)) out.push(Decoration.replace({ widget: new TextWidget('', 'cm-hr') }).range(from, to))
          break
        case 'InlineMath': {
          const m = touched(from, to) ? null : findInlineMath(doc.sliceString(from, to), 0)
          if (m) out.push(Decoration.replace({ widget: new MathWidget(m.tex, m.display) }).range(from, to))
          return false
        }
        case 'BlockMath': {
          const block = indentedBlock(from, to)
          if (!block || touched(block.lineFrom, to)) return false
          const src = dedentBlock(doc.sliceString(block.lineFrom, to), block.cols, state.tabSize).trim()
          const tex = src.length >= 4 && src.endsWith('$$') ? src.slice(2, -2) : src.slice(2)
          out.push(Decoration.replace({ widget: new MathWidget(tex, true, block.cols), block: true }).range(block.lineFrom, to))
          return false
        }
        case 'FencedCode': {
          const info = node.node.getChild('CodeInfo')
          const lang = info ? doc.sliceString(info.from, info.to).trim() : ''
          const block = indentedBlock(from, to)
          const langName = lang.split(/\s/)[0]
          if (block && hasCodeBlock(langName) && !touched(block.lineFrom, to)) {
            const raw = doc.sliceString(block.lineFrom, to)
            const depKey = /^calc$/i.test(langName) ? calcDepsKey(raw) : ''
            out.push(Decoration.replace({ widget: new RenderedWidget(raw, host, block.indent, block.cols, depKey), block: true }).range(block.lineFrom, to))
            return false
          }
          const first = doc.lineAt(from).number
          const last = doc.lineAt(to).number
          const nested = block && block.cols > 0 && !touched(block.lineFrom, to) ? block.cols : 0
          for (let n = first; n <= last; n++) {
            const line = doc.line(n)
            const edge = n === first ? ' cm-codeblock-begin' : n === last ? ' cm-codeblock-end' : ''
            if (nested > 0) {
              out.push(Decoration.line({ class: `cm-codeblock${edge}`, attributes: { style: `margin-left: ${nested}ch` } }).range(line.from))
              const p = indentPrefixLength(line.text, nested, state.tabSize)
              if (p > 0) out.push(hide.range(line.from, line.from + p))
            } else {
              out.push(lineClass(`cm-codeblock${edge}`).range(line.from))
            }
          }
          return false
        }
        case 'Table': {
          const block = indentedBlock(from, to)
          if (block && !touched(block.lineFrom, to)) {
            out.push(Decoration.replace({ widget: new RenderedWidget(doc.sliceString(block.lineFrom, to), host, block.indent, block.cols), block: true }).range(block.lineFrom, to))
          }
          return false
        }
        case 'Paragraph': {
          // Fallback when Lezer's GFM table parser skips a table whose header contains `|` inside `$LaTeX$` or `` `code` ``.
          const block = indentedBlock(from, to)
          if (!block || touched(block.lineFrom, to)) break
          const raw = doc.sliceString(block.lineFrom, to)
          if (!raw.includes('|')) break
          const dedented = dedentBlock(raw, block.cols, state.tabSize)
          const lines = dedented.split('\n')
          if (lines.length >= 2 && T.parseTable(dedented) && T.splitRow(lines[0]).length === T.splitRow(lines[1]).length) {
            out.push(Decoration.replace({ widget: new RenderedWidget(raw, host, block.indent, block.cols), block: true }).range(block.lineFrom, to))
            return false
          }
          break
        }
        case 'HTMLTag': {
          const tag = doc.sliceString(from, to)
          if (tag.startsWith('<!--')) {
            if (!touched(from, to)) out.push(hide.range(from, to))
            else add(mark('cm-comment'), from, to)
            break
          }
          if (tag.toLowerCase() !== '<u>') break // <u>underline</u>
          const close = doc.sliceString(to, doc.lineAt(to).to).toLowerCase().indexOf('</u>')
          if (close < 0) break
          add(mark('cm-underline'), to, to + close)
          if (!touched(from, to + close + 4)) {
            out.push(hide.range(from, to))
            out.push(hide.range(to + close, to + close + 4))
          }
          break
        }
      }
    },
  })
  return Decoration.set(out, true)
}

function livePreviewField(host: LinkHost) {
  return StateField.define<DecorationSet>({
    create: (state) => safeBuild(state, host),
    update(decorations, tr) {
      const stale = tr.docChanged || tr.selection || tr.effects.some((e) => e.is(refresh)) || syntaxTree(tr.state) !== syntaxTree(tr.startState)
      return stale ? safeBuild(tr.state, host) : decorations
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}

// shortcut: rebuilds decorations for the whole note on every change; fine for notes up to a few thousand lines,
// restrict to the viewport if long notes start to lag.
function safeBuild(state: EditorState, host: LinkHost): DecorationSet {
  try {
    return build(state, host)
  } catch (e) {
    console.error('Live Preview failed; showing source', e)
    return Decoration.none
  }
}

/** Re-render links (resolved/unresolved) after the note list changed. */
export const refreshPreview = (view: EditorView) => view.dispatch({ effects: refresh.of(null) })

/** Settings (properties mode, line breaks), property types, or GitHub tree cache changed: redraw. */
const followRenderSettings = ViewPlugin.define((view) => {
  let alive = true
  const trigger = () =>
    queueMicrotask(() => {
      if (!alive) return
      propertiesNonce++
      view.dispatch({ effects: refresh.of(null) })
    })
  const off = onRenderChange(trigger)
  const offGh = subscribeGithub(() => {
    if (githubConfig()) trigger()
  })
  return { destroy: () => ((alive = false), off(), offGh()) }
})

export function livePreview(host: LinkHost) {
  return [livePreviewField(host), followRenderSettings, EditorView.editorAttributes.of({ class: 'is-live-preview' })]
}

/** The note's `cssclasses` on the editor root (Live Preview and Source), so a snippet can style that note. */
export const noteCssClasses = EditorView.editorAttributes.compute(['doc'], (state) => {
  const fm = readFrontmatter(state.sliceDoc(0, Math.min(state.doc.length, 20_000)))
  return { class: fm ? cssClasses(state.sliceDoc(0, fm.end)).join(' ') : '' }
})

// --- links: click to follow ---

const LINK_AT = /!?\[\[([^\]\n]+?)\]\]|\[[^\]\n]*\]\(([^)\s]+)\)|https?:\/\/[^\s)>\]]+/g

function linkAt(state: EditorState, pos: number): { target?: string; href?: string } | null {
  const line = state.doc.lineAt(pos)
  const at = pos - line.from
  for (const m of line.text.matchAll(LINK_AT)) {
    if (at < m.index || at > m.index + m[0].length) continue
    if (m[1]) return { target: m[1].split('|')[0].trim() }
    const href = m[2] ?? m[0]
    if (href.startsWith('#')) return { target: href }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { href }
    try {
      return { target: decodeURIComponent(href).replace(/\.md(?=#|$)/i, '') }
    } catch {
      return null
    }
  }
  return null
}

/** Pasting or dropping images, PDF, audio or video stores them in the vault and inserts an embed link (as Obsidian). */
export function attachmentDrop(host: LinkHost) {
  const insert = async (view: EditorView, files: File[], at: number) => {
    const links: string[] = []
    for (const file of files) {
      const pasted = !file.name || /^image\.\w+$/.test(file.name) // a screenshot from the clipboard
      const name = pasted ? `Pasted image ${stamp()}.${file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'}` : file.name
      const path = await host.saveAttachment(name, new Uint8Array(await file.arrayBuffer()))
      if (path) links.push(`!${host.formatLink ? host.formatLink(path) : `[[${path}]]`}`)
    }
    const text = links.join('\n')
    if (text) view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } })
  }
  return EditorView.domEventHandlers({
    paste(e, view) {
      const files = [...(e.clipboardData?.files ?? [])]
      if (!files.length) return false
      e.preventDefault()
      void insert(view, files, view.state.selection.main.head)
      return true
    },
    drop(e, view) {
      const dragged = e.dataTransfer?.getData('application/x-bedrock-note') // a file from the tree (Panels.tsx DRAG): its id
      const link = dragged && host.fileLink?.(dragged)
      if (link) {
        e.preventDefault()
        const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
        view.dispatch({ changes: { from: at, insert: link }, selection: { anchor: at + link.length } })
        view.focus()
        return true
      }
      const files = [...(e.dataTransfer?.files ?? [])]
      if (!files.length) return false
      e.preventDefault()
      void insert(view, files, view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head)
      return true
    },
  })
}

const stamp = () => {
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
}

/** Live Preview: a click on a rendered link follows it. Both modes: Ctrl/Cmd+click on any link. */
export function followLinks(host: LinkHost, livePreviewMode: boolean) {
  return EditorView.domEventHandlers({
    mousedown(e, view) {
      if (e.button !== 0 || isLongPressSuppressed()) return false
      const rendered = livePreviewMode && (e.target as HTMLElement).closest('.cm-wikilink, .cm-link')
      if (!rendered && !(e.ctrlKey || e.metaKey)) return false
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
      const link = pos === null ? null : linkAt(view.state, pos)
      if (!link) return false
      e.preventDefault()
      if (link.target) host.open(link.target)
      else if (link.href && /^(https?|mailto):/i.test(link.href)) window.open(link.href)
      return true
    },
  })
}

// --- [[ autocomplete ---

/** Replaces from..to with the link text and closes the link; `extra` is a change elsewhere in the same step (a new ^id). */
function insertLink(view: EditorView, from: number, to: number, text: string, extra?: ChangeSpec) {
  const closed = view.state.sliceDoc(to, to + 2) === ']]' // closeBrackets may have added them already
  const changes = view.state.changes([{ from, to, insert: closed ? text : `${text}]]` }, ...(extra ? [extra] : [])])
  view.dispatch({ changes, selection: { anchor: changes.mapPos(to, 1) + (closed ? 2 : 0) } })
}

/** Replaces `[[…` with a formatted link ([[wikilink]] or [markdown](link)); `extra` is a change elsewhere (a new ^id). */
function insertFormatted(view: EditorView, openFrom: number, to: number, host: LinkHost, target: string, alias = '', sub = '', extra?: ChangeSpec) {
  const formatted = host.formatLink ? host.formatLink(target, alias, sub) : `[[${target}${sub}${alias ? `|${alias}` : ''}]]`
  if (formatted.startsWith('[[') && formatted.endsWith(']]')) {
    return insertLink(view, openFrom + 2, to, formatted.slice(2, -2), extra)
  }
  const closed = view.state.sliceDoc(to, to + 2) === ']]'
  const end = to + (closed ? 2 : 0)
  const changes = view.state.changes([{ from: openFrom, to: end, insert: formatted }, ...(extra ? [extra] : [])])
  view.dispatch({ changes, selection: { anchor: changes.mapPos(end, 1) } })
}

/** [[name, [[alias (-> [[Note|alias]]), [[Note#heading, [[Note#^block, [[#heading, [[## vault headings, [[^^ vault blocks. */
export function linkCompletion(host: LinkHost) {
  return (cx: CompletionContext): CompletionResult | null => {
    const typed = cx.matchBefore(/\[\[[^\]|\n]*$/)
    if (!typed) return null
    const start = typed.from + 2
    const q = parseLinkQuery(typed.text.slice(2))
    const current = cx.state.doc.toString()
    let all: LinkNote[] | undefined
    const notes = () => (all ??= host.notes?.() ?? []) // read once per keystroke
    const noteNamed = (name: string): LinkNote | undefined => {
      const n = name.toLowerCase().replace(/\.md$/, '')
      return notes().find((x) => x.name.toLowerCase() === n) ?? notes().find((x) => x.name.split('/').pop()!.toLowerCase() === n.split('/').pop())
    }
    /** A block's id, created (in its note) when it has none; returns the change for the current note, if that's where. */
    const blockId = (note: LinkNote | null, block: ReturnType<typeof noteBlocks>[number]): { id: string; extra?: ChangeSpec } => {
      if (block.id) return { id: block.id }
      const id = newBlockId()
      if (!note || note.text === current) {
        const line = cx.state.doc.line(block.line + 1)
        const keep = line.text.trimEnd().length // only the end changes: the link may be typed on this very line
        return { id, extra: { from: line.from + keep, to: line.to, insert: withBlockId(line.text, block, id).slice(keep) } }
      }
      host.editLine?.(note.id, block.line, (l) => withBlockId(l, block, id))
      return { id }
    }

    if (q.kind === 'notes') {
      const options: Completion[] = host.names().map((label) => ({ label, type: 'text', apply: (view, _c, _from, to) => insertFormatted(view, typed.from, to, host, label) }))
      for (const note of notes()) {
        for (const alias of note.aliases) {
          options.push({ label: alias, detail: `→ ${note.name}`, type: 'text', apply: (view, _c, _from, to) => insertFormatted(view, typed.from, to, host, note.name, alias) })
        }
      }
      return { from: start, options, validFor: /^[^\]|#\n]*$/ }
    }
    if (q.kind === 'headings' || q.kind === 'blocks') {
      const note = q.note ? (noteNamed(q.note) ?? null) : null
      if (q.note && !note) return null
      const text = note?.text ?? current
      if (q.kind === 'headings') {
        const options: Completion[] = headings(text).map((h) => ({
          label: h.text,
          detail: `H${h.level}`,
          type: 'text',
          apply: (view, _c, from, to) => (note ? insertFormatted(view, typed.from, to, host, note.name, '', `#${h.text}`) : insertLink(view, from, to, h.text)),
        }))
        return { from: start + q.offset, options, validFor: /^[^\]|#^\n]*$/ }
      }
      const options: Completion[] = noteBlocks(text).map((block) => ({
        label: block.text.length > 80 ? `${block.text.slice(0, 80)}…` : block.text,
        detail: block.id ? `^${block.id}` : undefined,
        type: 'text',
        apply: (view, _c, from, to) => {
          const { id, extra } = blockId(note, block)
          if (note) insertFormatted(view, typed.from, to, host, note.name, '', `#^${id}`, extra)
          else insertLink(view, from, to, id, extra)
        },
      }))
      return { from: start + q.offset, options }
    }
    if (q.kind === 'vaultHeadings') {
      const options: Completion[] = searchHeadings(notes(), q.query).map(({ note, heading }) => ({
        label: heading.text,
        detail: note.name,
        type: 'text',
        apply: (view, _c, _from, to) => insertFormatted(view, typed.from, to, host, note.name, '', `#${heading.text}`),
      }))
      return { from: start, options, filter: false }
    }
    const options: Completion[] = searchBlocks(notes(), q.query).map(({ note, block }) => ({
      label: block.text.length > 80 ? `${block.text.slice(0, 80)}…` : block.text,
      detail: note.name,
      type: 'text',
      apply: (view, _c, _from, to) => {
        const { id, extra } = blockId(note, block)
        insertFormatted(view, typed.from, to, host, note.name, '', `#^${id}`, extra)
      },
    }))
    return { from: start, options, filter: false }
  }
}

/** After an opening ==, offers the highlight colours (==🔴text==). */
export function highlightCompletion(cx: CompletionContext): CompletionResult | null {
  const line = cx.state.doc.lineAt(cx.pos)
  if (!isOpeningHighlight(line.text.slice(0, cx.pos - line.from))) return null
  return { from: cx.pos, options: HIGHLIGHT_COLORS.map((c) => ({ label: c.emoji, detail: c.label, type: 'text' })), filter: false }
}

/** Every completion source of this module, for autocompletion({ override }). */
export const markdownCompletions = (host: LinkHost): CompletionSource[] => [linkCompletion(host), highlightCompletion]

// --- formatting hotkeys ---

function toggleWrap(before: string, after = before) {
  return (view: EditorView) => {
    view.dispatch(
      view.state.changeByRange((range) => {
        const outer = view.state.sliceDoc(range.from - before.length, range.from) === before && view.state.sliceDoc(range.to, range.to + after.length) === after
        if (outer) {
          return {
            changes: [{ from: range.from - before.length, to: range.from }, { from: range.to, to: range.to + after.length }],
            range: EditorSelection.range(range.from - before.length, range.to - before.length),
          }
        }
        return {
          changes: [{ from: range.from, insert: before }, { from: range.to, insert: after }],
          range: EditorSelection.range(range.from + before.length, range.to + before.length),
        }
      }),
    )
    return true
  }
}

function addProperty(view: EditorView) {
  const text = view.state.doc.toString()
  if (!readFrontmatter(text)) view.dispatch({ changes: { from: 0, insert: '---\n---\n' } })
  focusNewProperty()
  propertiesNonce++
  const fm = readFrontmatter(view.state.doc.toString())!
  view.dispatch({ selection: { anchor: fm.end }, effects: refresh.of(null) }) // cursor out of the frontmatter so the panel shows
  return true
}

export type EditorFormat = 'bold' | 'italic' | 'strike' | 'highlight' | 'code' | 'underline' | 'property'
export function applyEditorFormat(view: EditorView, kind: EditorFormat) {
  if (kind === 'bold') toggleWrap('**')(view)
  else if (kind === 'italic') toggleWrap('*')(view)
  else if (kind === 'strike') toggleWrap('~~')(view)
  else if (kind === 'highlight') toggleWrap('==')(view)
  else if (kind === 'code') toggleWrap('`')(view)
  else if (kind === 'underline') toggleWrap('<u>', '</u>')(view)
  else if (kind === 'property') addProperty(view)
  view.focus()
}

export const formattingKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: toggleWrap('**') },
  { key: 'Mod-i', run: toggleWrap('*') },
  { key: 'Mod-u', run: toggleWrap('<u>', '</u>') },
  { key: 'Mod-Shift-h', run: toggleWrap('==') },
  { key: 'Mod-Shift-s', run: toggleWrap('~~') },
  { key: 'Mod-;', run: addProperty },
]

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
