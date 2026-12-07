import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorView, keymap } from '@codemirror/view'
import { Check, Pencil } from 'lucide'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { diffRange } from '../../../../shared/diff.ts'
import { BaseFile, BaseView } from './BaseView'
import { replaceCodeBlock } from './bases/base'
import { CanvasView } from './CanvasView'
import { highlightStyle } from './Editor'
import { extractSectionRange, YTextSlice } from './embedRange'
import { Icon } from './Icon'
import { obsidianSyntax } from './livePreview'
import { enhance, renderMarkdown, type WidgetSpec } from './markdown'
import { PdfViewer } from './PdfViewer'
import { readFrontmatter } from './properties'
import { useDocVersion } from './useDoc'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

type Deps = { vault: Vault; open: (target: string) => void; openFile: (id: string) => void }

const mounted = new Set<{ el: HTMLElement; root: Root }>()
// Embeds live in DOM that notes re-render at will: drop the React roots whose element has left the page.
setInterval(() => {
  for (const m of mounted) {
    if (m.el.isConnected) continue
    m.root.unmount()
    mounted.delete(m)
  }
}, 10_000)

/** Renders an embedded base, canvas, PDF, or editable note (![[Note]], ![[Note#Section]], ![[Note#^block]]) into a note. */
export function mountEmbed(el: HTMLElement, spec: WidgetSpec, deps: Deps) {
  const root = createRoot(el)
  mounted.add({ el, root })
  // Clicks inside stay inside: the note around it would otherwise move its cursor or follow links.
  for (const type of ['mousedown', 'click', 'dblclick', 'pointerdown', 'keydown']) el.addEventListener(type, (e) => e.stopPropagation())
  root.render(<Embed el={el} spec={spec} {...deps} />)
}

function Embed({ el, spec, vault, open, openFile }: Deps & { el: HTMLElement; spec: WidgetSpec }) {
  const host = useHostPath(el)
  if (spec.kind === 'note') {
    const targetDoc = vault.doc(spec.id)
    return targetDoc ? <NoteEmbed spec={spec} doc={targetDoc} vault={vault} open={open} /> : null
  }
  const id = spec.path ? vault.idByPath(spec.path) : undefined
  const doc = id ? vault.doc(id) : undefined
  if (spec.kind === 'pdf') {
    return <PdfViewer path={spec.path} sub={spec.sub} embedded vault={vault} onOpenNote={openFile} />
  }
  if (spec.kind === 'canvas') {
    return id && doc ? <div className="canvas-embed"><CanvasView id={id} doc={doc} vault={vault} awareness={vault.client.awareness} open={open} openFile={openFile} embedded /></div> : null
  }
  // `this` in an embedded base is the note it sits in (Obsidian), else the base itself
  if (spec.yaml !== undefined) {
    const hostId = host ? vault.idByPath(host) : undefined
    const setText = hostId
      ? (next: string) => {
          const text = replaceCodeBlock(vault.text(hostId), 'base', spec.yaml!, next)
          if (text !== null) vault.replaceText(hostId, text)
        }
      : undefined
    return <BaseView vault={vault} text={spec.yaml} setText={setText} selfPath={host} embedded open={open} openFile={openFile} />
  }
  return doc ? <BaseFile doc={doc} vault={vault} selfPath={host ?? spec.path} fixedView={spec.view} embedded open={open} openFile={openFile} /> : null
}

/** Reactive note/section/block embed in Live Preview with in-place CodeMirror CRDT editing. */
function NoteEmbed({
  spec,
  doc,
  vault,
  open,
}: {
  spec: Extract<WidgetSpec, { kind: 'note' }>
  doc: Y.Doc
  vault: Vault
  open: (target: string) => void
}) {
  useDocVersion(doc)
  const [editing, setEditing] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const ytext = doc.getText('text')
  const fullText = ytext.toString()
  const range = extractSectionRange(fullText, spec.sub)
  const canEdit = !vault.client.readOnly && range !== null
  const previewText = range?.text ?? null

  useEffect(() => {
    if (editing || !bodyRef.current || previewText === null) return
    const el = bodyRef.current
    el.innerHTML = renderMarkdown(previewText)
    enhance(el, (t) => vault.embedSource(t, spec.id), 1)
    for (const box of el.querySelectorAll<HTMLInputElement>('input.task-checkbox')) box.disabled = true
  }, [editing, previewText, vault, spec.id])

  const openEditor = () => {
    if (canEdit) setEditing(true)
  }

  return (
    <div className={`embed embed-editable${editing ? ' is-editing' : ''}${range === null ? ' is-missing' : ''}`}>
      <div className="embed-head">
        <a
          className="internal-link embed-link"
          data-target={spec.target}
          onClick={(e) => {
            e.preventDefault()
            open(spec.target)
          }}
        >
          {spec.target}
        </a>
        <div className="embed-actions">
          {editing ? (
            <button
              type="button"
              className="embed-action-btn is-done"
              title={tx('Готово (Esc)')}
              aria-label={tx('Готово')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setEditing(false)}
            >
              <Icon icon={Check} size={13} />
            </button>
          ) : (
            canEdit && (
              <button
                type="button"
                className="embed-action-btn"
                title={tx('Редактировать здесь')}
                aria-label={tx('Редактировать здесь')}
                onClick={openEditor}
              >
                <Icon icon={Pencil} size={13} />
              </button>
            )
          )}
          {spec.onEditRaw && (
            <button
              type="button"
              className="embed-action-btn"
              title={tx('Править ссылку ![[…]]')}
              aria-label={tx('Править ссылку ![[…]]')}
              onClick={() => spec.onEditRaw?.()}
            >
              &lt;&gt;
            </button>
          )}
        </div>
      </div>

      {editing && canEdit ? (
        <EmbedNoteEditor ytext={ytext} awareness={vault.client.awareness} sub={spec.sub} onDone={() => setEditing(false)} />
      ) : range !== null ? (
        <div
          className="embed-body"
          ref={bodyRef}
          onClick={(e) => {
            const link = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link')
            if (link?.dataset.target) {
              e.preventDefault()
              open(link.dataset.target)
            }
          }}
          onDoubleClick={(e) => {
            if (!canEdit) return
            const t = e.target as HTMLElement
            if (t.closest('a, button, input, summary, .bd-media')) return
            const nestedWidget = t.closest('.embed-widget')
            if (nestedWidget && bodyRef.current?.contains(nestedWidget)) return
            openEditor()
          }}
        />
      ) : null}
    </div>
  )
}

const EMBED_LOCAL = Symbol('embed-local-edit')

/** In-place CodeMirror editor for an embedded note (full Yjs yCollab) or section/block (YTextSlice CRDT sync). */
function EmbedNoteEditor({
  ytext,
  awareness,
  sub,
  onDone,
}: {
  ytext: Y.Text
  awareness: Awareness
  sub: string
  onDone: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef({ onDone })
  latest.current = { onDone }

  useEffect(() => {
    const el = host.current
    if (!el) return
    const full = ytext.toString()
    const useFullCollab = !sub && !(readFrontmatter(full)?.end ?? 0)
    const common = [
      markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [obsidianSyntax] }),
      syntaxHighlighting(highlightStyle),
      EditorView.lineWrapping,
      EditorView.domEventHandlers({
        blur: (_e, view) =>
          void setTimeout(() => {
            const insideEmbed = el.closest('.embed')?.contains(document.activeElement)
            if (!view.hasFocus && !insideEmbed) latest.current.onDone()
          }, 0),
      }),
    ]

    if (useFullCollab) {
      const undoManager = new Y.UndoManager(ytext)
      const view = new EditorView({
        parent: el,
        doc: full,
        extensions: [
          yCollab(ytext, awareness, { undoManager }),
          keymap.of([{ key: 'Escape', run: () => (latest.current.onDone(), true) }, indentWithTab, ...yUndoManagerKeymap, ...defaultKeymap]),
          ...common,
        ],
      })
      view.focus()
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      return () => {
        view.destroy()
        undoManager.destroy()
      }
    }

    const initial = extractSectionRange(full, sub)
    if (!initial) {
      latest.current.onDone()
      return
    }
    const slice = new YTextSlice(ytext, initial)
    let applyingRemote = false
    const view = new EditorView({
      parent: el,
      doc: initial.text,
      extensions: [
        history(),
        keymap.of([{ key: 'Escape', run: () => (latest.current.onDone(), true) }, indentWithTab, ...historyKeymap, ...defaultKeymap]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || applyingRemote) return
          slice.write(u.state.doc.toString(), EMBED_LOCAL)
        }),
        ...common,
      ],
    })
    const onRemote = (_ev: Y.YTextEvent, tr: Y.Transaction) => {
      if (tr.origin === EMBED_LOCAL) return
      const next = slice.read()
      const cur = view.state.doc.toString()
      if (next === cur) return
      const d = diffRange(cur, next)
      applyingRemote = true
      try {
        view.dispatch({ changes: { from: d.from, to: d.to, insert: d.insert } })
      } finally {
        applyingRemote = false
      }
    }
    ytext.observe(onRemote)
    view.focus()
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    return () => {
      ytext.unobserve(onRemote)
      view.destroy()
    }
  }, [ytext, awareness, sub])

  return <div className="embed-cm" ref={host} />
}

/** The note around an embed: the nearest element with data-path (set on the reader / editor root). */
function useHostPath(el: HTMLElement): string | undefined {
  const [path, setPath] = useState<string | undefined>()
  useLayoutEffect(() => {
    const read = () => setPath(el.closest<HTMLElement>('[data-path]')?.dataset.path)
    if (el.isConnected) return read()
    // the widget is built before the note puts it on the page
    const raf = requestAnimationFrame(read)
    return () => cancelAnimationFrame(raf)
  }, [el])
  return path
}
