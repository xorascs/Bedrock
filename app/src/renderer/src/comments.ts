// Comments in the margins: threads live in the note's Y.Doc (map 'comments'), not in the .md file.
// Each thread is a Y.Map and its replies a Y.Array, so concurrent replies and resolves merge instead of overwriting.
import * as Y from 'yjs'

export type Reply = { author: string; at: number; text: string }
export type Thread = {
  id: string
  /** Y.RelativePosition JSON in Y.Text 'text': the range follows edits. */
  from: unknown
  to: unknown
  quote: string
  author: string
  color: string
  at: number
  text: string
  replies: Reply[]
  resolved: boolean
}
/** A thread with its current place in the text; null when the commented text was deleted. */
export type Placed = Thread & { range: { from: number; to: number } | null }

export const commentsOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('comments')

/** Relative positions for [from, to): the start sticks to the first character, the end to the last one. */
export function anchor(doc: Y.Doc, from: number, to: number) {
  const text = doc.getText('text')
  return {
    from: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from, 0)),
    to: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to, -1)),
    quote: text.toString().slice(from, to),
  }
}

export function addThread(
  doc: Y.Doc,
  place: { from: unknown; to: unknown; quote: string },
  by: { author: string; color: string },
  text: string,
  at = Date.now(),
  id: string = crypto.randomUUID(),
): string {
  const thread = new Y.Map<unknown>()
  doc.transact(() => {
    for (const [k, v] of Object.entries({ id, ...place, ...by, at, text, resolved: false })) thread.set(k, v)
    thread.set('replies', new Y.Array<Reply>())
    commentsOf(doc).set(id, thread)
  })
  return id
}

export function reply(doc: Y.Doc, id: string, author: string, text: string, at = Date.now()) {
  ;(commentsOf(doc).get(id)?.get('replies') as Y.Array<Reply> | undefined)?.push([{ author, at, text }])
}

export function setResolved(doc: Y.Doc, id: string, resolved: boolean) {
  commentsOf(doc).get(id)?.set('resolved', resolved)
}

/** Deletes a thread; only its author may. */
export function removeThread(doc: Y.Doc, id: string, user: string): boolean {
  const map = commentsOf(doc)
  if (map.get(id)?.get('author') !== user) return false
  map.delete(id)
  return true
}

/** Deletes a reply (found by author and time, as indexes shift); only its author may. */
export function removeReply(doc: Y.Doc, id: string, r: Reply, user: string): boolean {
  const replies = commentsOf(doc).get(id)?.get('replies') as Y.Array<Reply> | undefined
  const i = replies?.toArray().findIndex((x) => x.author === r.author && x.at === r.at) ?? -1
  if (!replies || i < 0 || r.author !== user) return false
  replies.delete(i, 1)
  return true
}

const absolute = (doc: Y.Doc, json: unknown) => {
  try {
    return Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc)?.index ?? null
  } catch {
    return null // malformed position from an older/foreign client
  }
}

/** Where a thread is now; null when its text is gone. */
export function rangeOf(doc: Y.Doc, t: Pick<Thread, 'from' | 'to'>): { from: number; to: number } | null {
  const from = absolute(doc, t.from)
  const to = absolute(doc, t.to)
  return from === null || to === null || to <= from ? null : { from, to }
}

/** All threads in text order; those whose text was deleted come last. */
export function threads(doc: Y.Doc): Placed[] {
  return [...commentsOf(doc).values()]
    .map((m) => {
      const t = m.toJSON() as Thread
      return { ...t, replies: t.replies ?? [], range: rangeOf(doc, t) }
    })
    .sort((a, b) => (a.range?.from ?? Infinity) - (b.range?.from ?? Infinity) || a.at - b.at)
}

/** Unresolved threads matching the hovered highlight ids, in thread order. */
export function threadsByIds(list: Placed[], ids: readonly string[]): Placed[] {
  const wanted = new Set(ids)
  return list.filter((t) => !t.resolved && wanted.has(t.id))
}
