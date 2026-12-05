// Editing commands for the palette: insert callout, insert table, add internal link.
import { startCompletion } from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import type { AppCtx, Command } from './appContext'
import { NEW_TABLE } from './tables'
import { tx } from './i18n.ts'

/** Wraps the selected lines (or the current line) in a callout; "note" stays selected to type another type. */
export function insertCallout(view: EditorView) {
  const { state } = view
  const sel = state.selection.main
  const first = state.doc.lineAt(sel.from)
  const last = state.doc.lineAt(sel.to)
  const body = state.sliceDoc(first.from, last.to).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')
  view.dispatch({ changes: { from: first.from, to: last.to, insert: `> [!note]\n${body}` }, selection: { anchor: first.from + 4, head: first.from + 8 } })
  view.focus()
}

/** A 3-column table on its own lines, cursor in the first header cell. */
export function insertTable(view: EditorView) {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  const at = line.text.trim() ? line.to : line.from
  const before = line.text.trim() ? '\n\n' : ''
  view.dispatch({ changes: { from: at, to: line.text.trim() ? at : line.to, insert: `${before}${NEW_TABLE}\n` }, selection: { anchor: at + before.length + 2 } })
  view.focus()
}

/** [[selection]], or [[]] with the note list open. */
export function addInternalLink(view: EditorView) {
  const sel = view.state.selection.main
  if (sel.empty) {
    view.dispatch({ changes: { from: sel.from, insert: '[[]]' }, selection: { anchor: sel.from + 2 } })
    startCompletion(view)
  } else {
    view.dispatch({ changes: [{ from: sel.from, insert: '[[' }, { from: sel.to, insert: ']]' }], selection: { anchor: sel.to + 4 } })
  }
  view.focus()
}

export function markdownCommands(ctx: AppCtx): Command[] {
  const withEditor = (f: (view: EditorView) => void) => () => {
    const view = ctx.activeEditor()
    if (view) f(view)
  }
  return [
    { id: 'insert-callout', label: tx('Вставить callout'), run: withEditor(insertCallout) },
    { id: 'insert-table', label: tx('Вставить таблицу'), run: withEditor(insertTable) },
    { id: 'add-internal-link', label: tx('Добавить внутреннюю ссылку'), run: withEditor(addInternalLink) },
  ]
}
