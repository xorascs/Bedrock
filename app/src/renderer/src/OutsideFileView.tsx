// A window editing one .md file outside the vault (opened from Explorer): plain Markdown editor, saved to that file, no sync.
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { EditorView, keymap } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { highlightStyle } from './Editor'
import './settings.css'
import { tx } from './i18n.ts'

const SAVE_MS = 500

export function OutsideFileView({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const name = path.split(/[\\/]/).pop() ?? path

  useEffect(() => {
    document.title = name
    let view: EditorView | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: string | null = null
    const save = async () => {
      clearTimeout(timer)
      if (pending === null) return
      const text = pending
      pending = null
      try {
        await window.bedrock.writeOutside(text)
        setError('')
      } catch (e) {
        setError(tx("Не удалось сохранить: {0}", (e as Error).message))
      }
    }
    const unsubscribe = window.bedrock.onClosing(() => void save().then(() => window.bedrock.closeNow()))
    void window.bedrock.readOutside().then(
      (text) => {
        if (!host.current) return
        view = new EditorView({
          parent: host.current,
          doc: text ?? '',
          extensions: [
            history(),
            keymap.of([...defaultKeymap, ...historyKeymap]),
            markdown(),
            syntaxHighlighting(highlightStyle),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ spellcheck: 'true' }),
            EditorView.updateListener.of((u) => {
              if (!u.docChanged) return
              pending = u.state.doc.toString()
              clearTimeout(timer)
              timer = setTimeout(() => void save(), SAVE_MS)
            }),
          ],
        })
        view.focus()
      },
      (e) => setError(tx("Не удалось открыть: {0}", (e as Error).message)),
    )
    return () => {
      unsubscribe()
      void save()
      view?.destroy()
    }
  }, [path])

  return (
    <div className="outside-file editor">
      {error && <p className="error">{error}</p>}
      <div ref={host} />
    </div>
  )
}
