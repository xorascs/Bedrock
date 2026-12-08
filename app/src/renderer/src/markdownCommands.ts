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

/** A block on its own lines (after the current line unless it is empty), cursor `cursor` chars into it. */
export function insertBlock(view: EditorView, text: string, cursor: number) {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  const at = line.text.trim() ? line.to : line.from
  const before = line.text.trim() ? '\n\n' : ''
  view.dispatch({ changes: { from: at, to: line.text.trim() ? at : line.to, insert: `${before}${text}\n` }, selection: { anchor: at + before.length + cursor } })
  view.focus()
}

/** A 3-column table on its own lines, cursor in the first header cell. */
export const insertTable = (view: EditorView) => insertBlock(view, NEW_TABLE, 2)

// Game-design starters (functions: tx() needs the language picked at startup).
const FENCE = '```'
export const stateDiagram = () => `${FENCE}mermaid\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> Run: ${tx('ввод')}\n  Run --> Jump: Space\n  Jump --> Idle: ${tx('на земле')}\n  Run --> Idle: ${tx('стоп')}\n${FENCE}`
export const flowchart = () => `${FENCE}mermaid\nflowchart TD\n  A[${tx('Начало')}] --> B{${tx('Условие?')}}\n  B -- ${tx('да')} --> C[${tx('Результат')}]\n  B -- ${tx('нет')} --> D[${tx('Иначе')}]\n${FENCE}`
export const keymapTemplate = () => `${FENCE}keymap\n[${tx('Пешком')}]\nW / Up | ${tx('Вперёд')}\nSpace | ${tx('Прыжок')}\nE | ${tx('Взаимодействие')} | Hold — ${tx('подобрать')}\n[${tx('Общее')}]\nEsc | ${tx('Пауза')}\n${FENCE}`
export const dialogueTemplate = () => `${FENCE}dialogue\n# start\n${tx('Торговец')}: ${tx('Чего тебе?')}\n> ${tx('Купить ключ')} [set: has_key] -> shop\n? has_key > ${tx('Пройти')} -> END\n> ${tx('Уйти')} -> END\n# shop\n${tx('Торговец')}: ${tx('Держи.')}\n-> start\n${FENCE}`
export const CALC_TABLE = `${FENCE}calc\nlevel: 1..10\nxp = level ^ 2 * 100\ntotal = (prev.total || 0) + xp\nsum: xp\n${FENCE}`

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
    { id: 'insert-state-diagram', label: tx('Вставить диаграмму состояний'), run: withEditor((v) => insertBlock(v, stateDiagram(), FENCE.length + 8)) },
    { id: 'insert-flowchart', label: tx('Вставить блок-схему'), run: withEditor((v) => insertBlock(v, flowchart(), FENCE.length + 8)) },
    { id: 'insert-keymap', label: tx('Вставить карту управления (keymap)'), run: withEditor((v) => insertBlock(v, keymapTemplate(), FENCE.length + 7)) },
    { id: 'insert-dialogue', label: tx('Вставить диалог (dialogue)'), run: withEditor((v) => insertBlock(v, dialogueTemplate(), FENCE.length + 9)) },
    { id: 'insert-calc', label: tx('Вставить таблицу баланса (calc)'), run: withEditor((v) => insertBlock(v, CALC_TABLE, FENCE.length + 5)) },
    { id: 'add-internal-link', label: tx('Добавить внутреннюю ссылку'), run: withEditor(addInternalLink) },
  ]
}
