// Following a colleague: open the file they have open and keep their cursor in view, until a click on their avatar,
// Esc or our own typing.
import { EditorView } from '@codemirror/view'
import { useEffect, useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import type { AppCtx } from './appContext'

let target: number | null = null // awareness clientId we follow
let ctxRef: AppCtx | null = null
let opened: string | null = null // the file we opened for them, to notice when the user goes elsewhere
let lastCursor = ''
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const set = (id: number | null) => {
  target = id
  opened = null
  lastCursor = ''
  listeners.forEach((l) => l())
}

/** The colleague (awareness clientId) we follow, or null. */
export const useFollowing = () => useSyncExternalStore(subscribe, () => target)
export const stopFollow = () => target !== null && set(null)
export function toggleFollow(clientId: number) {
  set(target === clientId ? null : clientId)
  step()
}

function step() {
  const ctx = ctxRef
  if (!ctx || target === null) return
  const state = ctx.vault.client.awareness.getStates().get(target)
  if (!state?.user) return stopFollow() // they went offline
  const docId = state.doc as string | null | undefined
  if (!docId) return
  if (ctx.activeFile?.id !== docId) {
    if (opened === docId) return stopFollow() // we left their file ourselves
    opened = docId
    lastCursor = ''
    ctx.openNote(docId)
    setTimeout(step, 300) // their cursor, once the editor is there
    return
  }
  opened = docId
  const head = (state.cursor as { head?: unknown } | undefined)?.head
  const view = ctx.activeEditor()
  const doc = ctx.vault.doc(docId)
  const key = JSON.stringify(head)
  if (!head || !view || !doc || key === lastCursor) return
  const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(head), doc)?.index
  if (pos === undefined || pos > view.state.doc.length) return
  lastCursor = key
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
}

const typing = (e: KeyboardEvent) =>
  e.key === 'Escape' || (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || ['Backspace', 'Delete', 'Enter'].includes(e.key)))

/** Drives following; call on every render of the app shell (the status bar indicator does). */
export function useFollow(ctx: AppCtx): number | null {
  ctxRef = ctx
  const id = useFollowing()
  useEffect(() => {
    if (id === null) return
    const awareness = ctx.vault.client.awareness
    const onKey = (e: KeyboardEvent) => typing(e) && stopFollow()
    awareness.on('change', step)
    addEventListener('keydown', onKey, true)
    return () => {
      awareness.off('change', step)
      removeEventListener('keydown', onKey, true)
    }
  }, [id, ctx.vault])
  return id
}
