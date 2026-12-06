import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { useEffect, useRef } from 'react'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { highlightStyle } from './Editor'
import { obsidianSyntax } from './livePreview'

/** A small Markdown editor for a canvas text card: CodeMirror bound to the card's own Y.Text so concurrent edits merge. */
export function CardEditor({ ytext, awareness, onDone, hint }: { ytext: Y.Text; awareness: Awareness; onDone: () => void; hint?: string }) {
  const el = useRef<HTMLDivElement>(null)
  const latest = useRef({ onDone })
  latest.current = { onDone }

  useEffect(() => {
    const undoManager = new Y.UndoManager(ytext)
    const v = new EditorView({
      parent: el.current!,
      doc: ytext.toString(),
      extensions: [
        yCollab(ytext, awareness, { undoManager }),
        keymap.of([{ key: 'Escape', run: () => (latest.current.onDone(), true) }, indentWithTab, ...yUndoManagerKeymap, ...defaultKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [obsidianSyntax] }),
        syntaxHighlighting(highlightStyle),
        EditorView.lineWrapping,
        placeholder(hint ?? ''),
        EditorView.domEventHandlers({ blur: (_e, view) => void setTimeout(() => !view.hasFocus && latest.current.onDone()) }),
      ],
    })
    v.focus()
    v.dispatch({ selection: { anchor: v.state.doc.length } })
    return () => {
      v.destroy()
      undoManager.destroy()
    }
  }, [ytext, awareness, hint])

  return <div className="cv-editor cv-cm" ref={el} />
}
