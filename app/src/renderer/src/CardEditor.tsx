import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { useEffect, useRef } from 'react'
import { highlightStyle } from './Editor'
import { obsidianSyntax } from './livePreview'

/** A small Markdown editor for a canvas text card: CodeMirror with the editor's highlighting, Esc leaves. */
export function CardEditor({ value, onChange, onDone, hint }: { value: string; onChange: (text: string) => void; onDone: () => void; hint?: string }) {
  const el = useRef<HTMLDivElement>(null)
  const latest = useRef({ onChange, onDone })
  latest.current = { onChange, onDone }
  const view = useRef<EditorView | null>(null)

  useEffect(() => {
    const v = new EditorView({
      parent: el.current!,
      doc: value,
      extensions: [
        history(),
        keymap.of([{ key: 'Escape', run: () => (latest.current.onDone(), true) }, indentWithTab, ...historyKeymap, ...defaultKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [obsidianSyntax] }),
        syntaxHighlighting(highlightStyle),
        EditorView.lineWrapping,
        placeholder(hint ?? ''),
        EditorView.updateListener.of((u) => u.docChanged && latest.current.onChange(u.state.doc.toString())),
        EditorView.domEventHandlers({ blur: (_e, v) => void setTimeout(() => !v.hasFocus && latest.current.onDone()) }),
      ],
    })
    view.current = v
    v.focus()
    v.dispatch({ selection: { anchor: v.state.doc.length } })
    return () => v.destroy()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // a colleague changed the card while it is open: take their text unless it is ours
  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])

  return <div className="cv-editor cv-cm" ref={el} />
}
