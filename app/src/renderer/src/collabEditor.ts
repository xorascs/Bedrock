// Editor side of comments and mentions: highlights of commented ranges, the "comment" button over a selection,
// the shared UI state the comments panel reads, and `@` completion.
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { type EditorState, type Extension, Facet, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, showTooltip, type Tooltip, ViewPlugin } from '@codemirror/view'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { anchor, commentsOf, type Placed, threads, threadsByIds } from './comments'
import { filterPeople, knownPeople, mentionText, type Person, typedMention } from './mentions'
import { LOCALE, tx } from './i18n.ts'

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

const when = (at: number) => new Date(at).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function hoverPost(author: string, color: string | undefined, at: number, text: string, reply?: boolean): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.className = reply ? 'cm-comment-hover-reply' : 'comment-post'
  const head = wrap.appendChild(document.createElement('div'))
  head.className = 'comment-head'
  const name = head.appendChild(document.createElement('span'))
  name.className = 'comment-author'
  if (color) name.style.color = color
  name.textContent = author
  const time = head.appendChild(document.createElement('span'))
  time.className = 'muted'
  time.textContent = when(at)
  const body = wrap.appendChild(document.createElement('div'))
  body.className = 'comment-text'
  body.textContent = text
  return wrap
}

function threadIdsOf(el: HTMLElement, stop: HTMLElement): string[] {
  const ids: string[] = []
  let cur: HTMLElement | null = el.closest<HTMLElement>('.cm-comment[data-thread]')
  while (cur && stop.contains(cur)) {
    const id = cur.dataset.thread
    if (id && !ids.includes(id)) ids.push(id)
    cur = cur.parentElement?.closest<HTMLElement>('.cm-comment[data-thread]') ?? null
  }
  return ids
}

function renderCommentHover(list: Placed[], close: () => void): HTMLDivElement {
  const dom = document.createElement('div')
  dom.className = 'comment-hover'
  for (const t of list) {
    const item = dom.appendChild(document.createElement('div'))
    item.className = 'comment-hover-item'
    if (t.color) item.style.setProperty('--comment-color', t.color)
    item.append(hoverPost(t.author, t.color, t.at, t.text))
    for (const r of t.replies) item.append(hoverPost(r.author, r.author === t.author ? t.color : undefined, r.at, r.text, true))
    const hint = item.appendChild(document.createElement('div'))
    hint.className = 'comment-hover-hint'
    hint.textContent = tx('Нажмите, чтобы ответить')
    item.onmousedown = (e) => {
      e.preventDefault()
      close()
      updateCommentUi({ focused: t.id })
      commentUi.reveal()
    }
  }
  return dom
}

const HOVER_OPEN_MS = 160
const HOVER_CLOSE_MS = 220

// Mounted in document.body (position: fixed) so container-type / note-scroll never clips or shifts it.
const commentHover = ViewPlugin.fromClass(
  class {
    private openTimer: ReturnType<typeof setTimeout> | undefined
    private closeTimer: ReturnType<typeof setTimeout> | undefined
    private popover: HTMLDivElement | null = null
    private shownKey = ''
    private stop: () => void

    constructor(view: EditorView) {
      const dom = view.dom
      const doc = view.state.facet(source)

      const hide = () => {
        clearTimeout(this.openTimer)
        clearTimeout(this.closeTimer)
        this.popover?.remove()
        this.popover = null
        this.shownKey = ''
      }
      const scheduleHide = () => {
        clearTimeout(this.openTimer)
        clearTimeout(this.closeTimer)
        this.closeTimer = setTimeout(hide, HOVER_CLOSE_MS)
      }
      const show = (mark: HTMLElement, ids: string[]) => {
        if (!doc || !mark.isConnected) return
        const hit = threadsByIds(threads(doc), ids)
        if (!hit.length) return hide()
        const key = hit.map((t) => `${t.id}:${t.replies.length}:${t.text}`).join('|')
        if (this.popover && this.shownKey === key) return
        hide()
        const box = renderCommentHover(hit, hide)
        box.addEventListener('mouseenter', () => clearTimeout(this.closeTimer))
        box.addEventListener('mouseleave', scheduleHide)
        box.style.visibility = 'hidden'
        document.body.append(box)
        const r = mark.getBoundingClientRect()
        const b = box.getBoundingClientRect()
        const left = Math.max(8, Math.min(r.left, window.innerWidth - b.width - 8))
        const top = r.top - b.height - 8 >= 42 ? r.top - b.height - 8 : Math.min(window.innerHeight - b.height - 8, r.bottom + 8)
        box.style.left = `${left}px`
        box.style.top = `${Math.max(42, top)}px`
        box.style.visibility = ''
        this.popover = box
        this.shownKey = key
      }

      const onOver = (e: MouseEvent) => {
        const target = e.target as HTMLElement | null
        const mark = target?.closest<HTMLElement>('.cm-comment[data-thread]')
        if (!mark || !dom.contains(mark)) return
        const ids = threadIdsOf(mark, dom)
        if (!ids.length) return
        clearTimeout(this.closeTimer)
        clearTimeout(this.openTimer)
        this.openTimer = setTimeout(() => show(mark, ids), HOVER_OPEN_MS)
      }
      const onOut = (e: MouseEvent) => {
        const from = (e.target as HTMLElement | null)?.closest<HTMLElement>('.cm-comment[data-thread]')
        if (!from) return
        const to = e.relatedTarget as HTMLElement | null
        if (to?.closest('.comment-hover') || to?.closest('.cm-comment[data-thread]')) return
        scheduleHide()
      }
      const onScroll = (e: Event) => {
        if (this.popover && e.target instanceof Node && this.popover.contains(e.target)) return
        hide()
      }

      dom.addEventListener('mouseover', onOver)
      dom.addEventListener('mouseout', onOut)
      dom.addEventListener('mousedown', hide)
      window.addEventListener('scroll', onScroll, true)
      window.addEventListener('keydown', hide)
      window.addEventListener('blur', hide)
      this.stop = () => {
        hide()
        dom.removeEventListener('mouseover', onOver)
        dom.removeEventListener('mouseout', onOut)
        dom.removeEventListener('mousedown', hide)
        window.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('keydown', hide)
        window.removeEventListener('blur', hide)
      }
    }

    destroy() {
      this.stop()
    }
  },
)

/** Highlights, hover preview, click-to-focus; always on (read-only users see comments too). */
export function comments(doc: Y.Doc): Extension {
  return [source.of(doc), highlightField, watchComments, clickHighlight, commentHover]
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
