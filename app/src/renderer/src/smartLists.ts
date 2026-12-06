// Smart lists (Obsidian 1.15): a list item moves and (out)dents together with its nested lines,
// Enter on an item with children starts a new first child. Plus auto-pairing of Markdown syntax.
import { moveLineDown, moveLineUp } from '@codemirror/commands'
import { getIndentUnit, indentString } from '@codemirror/language'
import { EditorSelection, type EditorState, type StateCommand, type TransactionSpec } from '@codemirror/state'
import { EditorView, type KeyBinding } from '@codemirror/view'

// indent, marker, optional task box
const ITEM = /^(\s*)([-*+]|\d+[.)])( \[.\])?(?:\s|$)/

function columns(text: string, tabSize: number) {
  let col = 0
  for (const ch of /^\s*/.exec(text)![0]) col = ch === '\t' ? col + tabSize - (col % tabSize) : col + 1
  return col
}

/** Number of the last line belonging to the item on line `n` (its more-indented lines). */
export function itemEnd(state: EditorState, n: number) {
  const { doc } = state
  const base = columns(doc.line(n).text, state.tabSize)
  let end = n
  for (let i = n + 1; i <= doc.lines; i++) {
    const text = doc.line(i).text
    if (!text.trim()) continue
    if (columns(text, state.tabSize) <= base) break
    end = i
  }
  return end
}

/** The cursor's line when it is a list item and the selection stays on that line. */
function itemLine(state: EditorState) {
  const { main } = state.selection
  const line = state.doc.lineAt(main.from)
  if (state.readOnly || main.to > line.to || !ITEM.test(line.text)) return null
  return line.number
}

/** Swaps adjacent line blocks [a1, a2] and [b1, b2] (A above B); selections move with their block. */
function swap(state: EditorState, a1: number, a2: number, b1: number, b2: number) {
  const { doc } = state
  const from = doc.line(a1).from, aEnd = doc.line(a2).to, bStart = doc.line(b1).from, to = doc.line(b2).to
  const a = doc.sliceString(from, aEnd), b = doc.sliceString(bStart, to)
  const ranges = state.selection.ranges.map((r) => {
    const d = r.from >= from && r.to <= aEnd ? b.length + 1 : r.from >= bStart && r.to <= to ? -(a.length + 1) : 0
    return EditorSelection.range(r.anchor + d, r.head + d)
  })
  return state.update({
    changes: { from, to, insert: b + state.lineBreak + a },
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: 'move.line',
  })
}

/** Moves the item with its children past the neighbouring sibling (or a single line when there is none). */
const moveItem = (dir: -1 | 1): StateCommand => ({ state, dispatch }) => {
  const first = itemLine(state)
  if (first === null) return false
  const { doc } = state
  const last = itemEnd(state, first)
  const base = columns(doc.line(first).text, state.tabSize)
  const sibling = (n: number) => ITEM.test(doc.line(n).text) && columns(doc.line(n).text, state.tabSize) === base
  if (dir < 0) {
    if (first === 1) return true
    let p = first - 1
    while (p > 1 && (!doc.line(p).text.trim() || columns(doc.line(p).text, state.tabSize) > base)) p--
    dispatch(sibling(p) ? swap(state, p, first - 1, first, last) : swap(state, first - 1, first - 1, first, last))
  } else {
    const next = last + 1
    if (next > doc.lines) return true
    dispatch(swap(state, first, last, next, sibling(next) ? itemEnd(state, next) : next))
  }
  return true
}

export const moveItemUp = moveItem(-1)
export const moveItemDown = moveItem(1)

/** Enter at the end of a non-empty item that has nested items: a new first child. */
export const insertChildItem: StateCommand = ({ state, dispatch }) => {
  const n = itemLine(state)
  const { main } = state.selection
  if (n === null || state.selection.ranges.length > 1 || !main.empty) return false
  const line = state.doc.line(n)
  const m = ITEM.exec(line.text)!
  if (main.head !== line.to || line.text.trim() === m[0].trim() || itemEnd(state, n) === n) return false
  let c = n + 1
  while (!state.doc.line(c).text.trim()) c++
  const child = ITEM.exec(state.doc.line(c).text)
  if (!child) return false
  // shortcut: ordered children are not renumbered (Markdown renders them in order anyway)
  const insert = state.lineBreak + child[1] + child[2] + (child[3] ? ' [ ]' : '') + ' '
  dispatch(state.update({ changes: { from: line.to, insert }, selection: { anchor: line.to + insert.length }, scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** Tab / Shift+Tab on a list item: (out)dents the selected items together with their children. */
const indentItem = (dir: 1 | -1): StateCommand => ({ state, dispatch }) => {
  const { doc } = state
  const start = doc.lineAt(state.selection.main.from)
  if (state.readOnly || state.selection.ranges.length > 1 || !ITEM.test(start.text)) return false
  const first = start.number
  const last = itemEnd(state, doc.lineAt(state.selection.main.to).number)
  const width = getIndentUnit(state)
  const unit = indentString(state, width)
  const changes: { from: number; to?: number; insert?: string }[] = []
  if (dir < 0 && columns(doc.line(first).text, state.tabSize) === 0) return true // top level: nowhere to go
  for (let i = first; i <= last; i++) {
    const line = doc.line(i)
    if (!line.text.trim()) continue
    if (dir > 0) {
      changes.push({ from: line.from, insert: unit })
      continue
    }
    let n = 0, col = 0
    while (n < line.text.length && /[ \t]/.test(line.text[n]) && col < width) col = line.text[n++] === '\t' ? col + state.tabSize - (col % state.tabSize) : col + 1
    if (n) changes.push({ from: line.from, to: line.from + n })
  }
  dispatch(state.update({ changes, userEvent: dir > 0 ? 'input.indent' : 'delete.dedent' }))
  return true
}

export const indentListItem = indentItem(1)
export const outdentListItem = indentItem(-1)

export const smartListKeymap: KeyBinding[] = [
  { key: 'Alt-ArrowUp', run: moveItemUp },
  { key: 'Alt-ArrowDown', run: moveItemDown },
  { key: 'Mod-Shift-ArrowUp', run: (v) => moveItemUp(v) || moveLineUp(v) },
  { key: 'Mod-Shift-ArrowDown', run: (v) => moveItemDown(v) || moveLineDown(v) },
  { key: 'Enter', run: insertChildItem },
  { key: 'Tab', run: indentListItem },
  { key: 'Shift-Tab', run: outdentListItem },
]

const PAIRED = ['*', '_', '=', '~', '`', '$']

/** Typing a Markdown syntax character over a selection wraps it (typing twice makes ** or ==). */
export function wrapSelection(state: EditorState, ch: string): TransactionSpec | null {
  if (!PAIRED.includes(ch) || state.readOnly || state.selection.ranges.some((r) => r.empty)) return null
  return {
    ...state.changeByRange((r) => ({
      changes: [{ from: r.from, insert: ch }, { from: r.to, insert: ch }],
      range: EditorSelection.range(r.anchor + 1, r.head + 1),
    })),
    userEvent: 'input.type',
  }
}

/** Auto-pairs Markdown syntax at an empty cursor (skips closing char; doubles `*`/`_`/`~`/`=`/`$` inside a pair). */
export function autoPairMarkdown(state: EditorState, ch: string): TransactionSpec | null {
  if (!PAIRED.includes(ch) || state.readOnly || state.selection.ranges.length !== 1) return null
  const r = state.selection.main
  if (!r.empty) return null
  const line = state.doc.lineAt(r.from)
  const before = r.from > line.from ? state.doc.sliceString(r.from - 1, r.from) : ''
  const after = r.from < line.to ? state.doc.sliceString(r.from, r.from + 1) : ''
  // Inside an empty pair ch|ch: typing ch again makes chch|chch (e.g. **|** or $$|$$) except backticks
  if (before === ch && after === ch && ch !== '`') {
    return { changes: { from: r.from, insert: ch + ch }, selection: { anchor: r.from + 1 }, userEvent: 'input.type' }
  }
  // Skip over an already-present closing delimiter
  if (after === ch && before && !/\s/.test(before)) {
    return { selection: { anchor: r.from + 1 }, userEvent: 'input.type' }
  }
  // Don't auto-pair inside a word (e.g. snake_case or 2*3) or before non-space/punctuation
  if (before && /[\p{L}\p{N}]/u.test(before)) return null
  if (after && /[\p{L}\p{N}]/u.test(after)) return null
  // Don't auto-pair `* ` bullet at line start
  if (ch === '*' && !line.text.slice(0, r.from - line.from).trim()) return null
  return { changes: { from: r.from, insert: ch + ch }, selection: { anchor: r.from + 1 }, userEvent: 'input.type' }
}

export const markdownPairs = EditorView.inputHandler.of((view, _from, _to, text) => {
  const spec = view.composing ? null : (wrapSelection(view.state, text) ?? autoPairMarkdown(view.state, text))
  if (spec) view.dispatch(spec)
  return !!spec
})
