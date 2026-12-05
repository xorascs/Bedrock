// Editor side of comments and mentions: highlights of commented ranges, the "comment" button over a selection,
// the shared UI state the comments panel reads, and `@` completion.
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { type EditorState, type Extension, Facet, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, showTooltip, type Tooltip, ViewPlugin } from '@codemirror/view'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { anchor, commentsOf, threads } from './comments'
import { filterPeople, knownPeople, mentionText, type Person, typedMention } from './mentions'
import { tx } from './i18n.ts'

// ---------- UI state shared with the comments panel ----------

export type Draft = { doc: Y.Doc; from: unknown; to: unknown; quote: string }
export const commentUi = {
  draft: null as Draft | null,
  focused: null as string | null,
  /** Shows the comments panel (set by the panel factory, which has the app context). */
  reveal: () => {},
  version: 0,
}
const listeners = new Set<() => void>()
export const subscribeCommentUi = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export function updateCommentUi(patch: Partial<Pick<typeof commentUi, 'draft' | 'focused'>>) {
  Object.assign(commentUi, patch)
  commentUi.version++
  listeners.forEach((l) => l())
}

// ---------- editor ----------

const source = Facet.define<Y.Doc, Y.Doc | undefined>({ combine: (v) => v[0] })

/** «Комментировать»: starts a comment on the selection (the text goes in the comments panel). */
export function startComment(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  const doc = view.state.facet(source)
  if (from === to || !doc) return false
  updateCommentUi({ draft: { doc, ...anchor(doc, from, to) }, focused: null })
  commentUi.reveal()
  return true
}

const setHighlights = StateEffect.define<DecorationSet>()

function highlights(state: EditorState): DecorationSet {
  const doc = state.facet(source)
  if (!doc) return Decoration.none
  const len = state.doc.length
  const marks = threads(doc)
    .filter((t) => !t.resolved && t.range && t.range.to <= len)
    .map((t) => Decoration.mark({ class: 'cm-comment', attributes: { 'data-thread': t.id, style: `--comment-color: ${t.color}` } }).range(t.range!.from, t.range!.to))
  return Decoration.set(marks, true)
}

const highlightField = StateField.define<DecorationSet>({
  create: highlights,
  update: (deco, tr) => tr.effects.find((e) => e.is(setHighlights))?.value ?? deco.map(tr.changes),
  provide: (f) => EditorView.decorations.from(f),
})

// Recomputes the highlights when anyone adds, resolves or deletes a thread.
const watchComments = ViewPlugin.fromClass(
  class {
    private stop: () => void
    constructor(view: EditorView) {
      const map = commentsOf(view.state.facet(source)!)
      let alive = true
      const refresh = () =>
        queueMicrotask(() => alive && view.dispatch({ effects: setHighlights.of(highlights(view.state)) })) // never inside another update
      map.observeDeep(refresh)
      this.stop = () => ((alive = false), map.unobserveDeep(refresh))
    }
    destroy() {
      this.stop()
    }
  },
)

const clickHighlight = EditorView.domEventHandlers({
  click: (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('.cm-comment')?.dataset.thread
    if (!id) return false
    updateCommentUi({ focused: id })
    commentUi.reveal()
    return false // the click still places the cursor
  },
})

/** Highlights, click-to-focus; always on (read-only users see comments too). */
export function comments(doc: Y.Doc): Extension {
  return [source.of(doc), highlightField, watchComments, clickHighlight]
}

/** Editable notes only: a small «Комментировать» button over a non-empty selection. */
export const commentButton = StateField.define<readonly Tooltip[]>({
  create: () => [],
  update(tips, tr) {
    if (!tr.docChanged && !tr.selection) return tips
    const r = tr.state.selection.main
    if (r.empty) return []
    return [
      {
        pos: r.head,
        above: r.head < r.anchor,
        arrow: false,
        create: (view) => {
          const dom = document.createElement('button')
          dom.className = 'cm-comment-button'
          dom.textContent = tx('Комментировать')
          dom.title = tx('Комментировать выделенное (Ctrl+Alt+M)')
          dom.onmousedown = (e) => {
            e.preventDefault() // keep the selection
            startComment(view)
          }
          return { dom }
        },
      },
    ]
  },
  provide: (f) => showTooltip.computeN([f], (s) => s.field(f)),
})

/** `@` completion: people the vault knows. */
export function mentionCompletion(doc: Y.Doc, awareness: Awareness) {
  return (cx: CompletionContext): CompletionResult | null => {
    const line = cx.state.doc.lineAt(cx.pos)
    const typed = typedMention(line.text.slice(0, cx.pos - line.from))
    if (!typed || cx.state.readOnly) return null
    const me = (awareness.getLocalState()?.user as Person | undefined)?.name ?? ''
    const online = [...awareness.getStates()].flatMap(([id, s]) => (id !== awareness.clientID && s.user ? [s.user as Person] : []))
    const people = filterPeople(knownPeople(awareness.doc, online, [doc], me), typed.query)
    if (!people.length) return null
    return { from: line.from + typed.from, filter: false, options: people.map((p) => ({ label: `@${p.name}`, apply: mentionText(p.name), type: 'variable' })) }
  }
}
