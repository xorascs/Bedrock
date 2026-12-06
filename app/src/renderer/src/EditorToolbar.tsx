// Mobile formatting toolbar anchored above the soft keyboard while editing a Markdown note.
import { indentLess, indentMore } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { Bold, ChevronDown, Code, Hash, Heading, Highlighter, IndentDecrease, IndentIncrease, Italic, Link2, List, Redo2, SquareCheck, Strikethrough, Undo2 } from 'lucide'
import { yUndoManagerKeymap } from 'y-codemirror.next'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { applyEditorFormat } from './livePreview'
import { addInternalLink } from './markdownCommands'
import { toggleBulletLine, toggleHeadingLine, toggleTaskLine } from './mobile'

function transformCurrentLines(view: EditorView, fn: (line: string) => string) {
  const { state } = view
  const sel = state.selection.main
  const first = state.doc.lineAt(sel.from)
  const last = state.doc.lineAt(sel.to)
  const changes: { from: number; to: number; insert: string }[] = []
  let delta = 0
  for (let n = first.number; n <= last.number; n++) {
    const line = state.doc.line(n)
    const next = fn(line.text)
    if (next !== line.text) {
      changes.push({ from: line.from, to: line.to, insert: next })
      delta += next.length - line.text.length
    }
  }
  if (!changes.length) return
  view.dispatch({ changes, selection: { anchor: Math.max(first.from, sel.head + delta) } })
  view.focus()
}

export function EditorToolbar({ getView }: { getView: () => EditorView | null }) {
  const run = (fn: (v: EditorView) => void) => () => {
    const v = getView()
    if (!v || v.state.readOnly) return
    fn(v)
  }
  const keepFocus = (e: React.SyntheticEvent) => e.preventDefault()

  const btn = (label: string, icon: Parameters<typeof Icon>[0]['icon'], onClick: () => void, text?: string) => (
    <button
      key={label}
      type="button"
      className="editor-tb-btn"
      title={label}
      aria-label={label}
      onMouseDown={keepFocus}
      onPointerDown={keepFocus}
      onClick={onClick}
    >
      {text ? <span className="editor-tb-sym">{text}</span> : <Icon icon={icon} size={17} />}
    </button>
  )

  return (
    <div className="editor-toolbar" role="toolbar" aria-label={tx('Форматирование')}>
      <div className="editor-toolbar-scroll">
        {btn(tx('Отменить'), Undo2, run((v) => { yUndoManagerKeymap[0]?.run?.(v); v.focus() }))}
        {btn(tx('Повторить'), Redo2, run((v) => { yUndoManagerKeymap[1]?.run?.(v); v.focus() }))}
        <span className="editor-tb-sep" />
        {btn(tx('Жирный'), Bold, run((v) => applyEditorFormat(v, 'bold')))}
        {btn(tx('Курсив'), Italic, run((v) => applyEditorFormat(v, 'italic')))}
        {btn(tx('Внутренняя ссылка'), Link2, run(addInternalLink), '[[')}
        {btn(tx('Заголовок'), Heading, run((v) => transformCurrentLines(v, toggleHeadingLine)))}
        {btn(tx('Чекбокс'), SquareCheck, run((v) => transformCurrentLines(v, toggleTaskLine)))}
        {btn(tx('Список'), List, run((v) => transformCurrentLines(v, toggleBulletLine)))}
        <span className="editor-tb-sep" />
        {btn(tx('Увеличить отступ'), IndentIncrease, run((v) => { indentMore(v); v.focus() }))}
        {btn(tx('Уменьшить отступ'), IndentDecrease, run((v) => { indentLess(v); v.focus() }))}
        <span className="editor-tb-sep" />
        {btn(tx('Код'), Code, run((v) => applyEditorFormat(v, 'code')))}
        {btn(tx('Зачёркнутый'), Strikethrough, run((v) => applyEditorFormat(v, 'strike')))}
        {btn(tx('Выделение'), Highlighter, run((v) => applyEditorFormat(v, 'highlight')))}
        {btn(tx('Тег'), Hash, run((v) => {
          const at = v.state.selection.main.head
          v.dispatch({ changes: { from: at, insert: '#' }, selection: { anchor: at + 1 } })
          v.focus()
        }))}
      </div>
      <button
        type="button"
        className="editor-tb-btn editor-tb-hide"
        title={tx('Скрыть клавиатуру')}
        aria-label={tx('Скрыть клавиатуру')}
        onMouseDown={keepFocus}
        onPointerDown={keepFocus}
        onClick={() => {
          const active = document.activeElement as HTMLElement | null
          active?.blur()
          getView()?.contentDOM.blur()
        }}
      >
        <Icon icon={ChevronDown} size={18} />
      </button>
    </div>
  )
}
