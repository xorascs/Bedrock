// @mentions: `@Имя` or `@[Имя Фамилия]`, people the vault knows, where the current user is mentioned, and notifications.
import * as Y from 'yjs'
import { commentsOf, rangeOf, type Thread } from './comments.ts'
import { tx } from './i18n.ts'

export type Person = { name: string; color: string }
export type MentionItem = { key: string; docId: string; at: number; line: number; snippet: string; author?: string; inComment: boolean }

// `@` must not follow a letter/digit, so e-mail addresses are not mentions.
const MENTION = /(?<![\p{L}\p{N}_])@(?:\[([^\]\n]+)\]|([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*))/gu

/** The text to insert for a person. */
export const mentionText = (name: string) => (/\s/.test(name) ? `@[${name}]` : `@${name}`)

/** Names mentioned in `text`, with their offsets. */
export function mentionsIn(text: string): { name: string; index: number }[] {
  return [...text.matchAll(MENTION)].map((m) => ({ name: (m[1] ?? m[2]).trim(), index: m.index }))
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()
export const mentions = (text: string, me: string) => mentionsIn(text).some((m) => same(m.name, me))

/** Shared list of people (vault.meta map 'people'): every client records itself on start. */
export const peopleOf = (meta: Y.Doc) => meta.getMap<{ color: string; lastSeen: number }>('people')

export function touchPerson(meta: Y.Doc, name: string, color: string, now = Date.now()) {
  peopleOf(meta).set(name, { color, lastSeen: now })
}

/** Everyone we can suggest after `@`: the people list, who is online, and comment authors (not `me`). */
export function knownPeople(meta: Y.Doc, online: Person[], docs: Y.Doc[], me: string): Person[] {
  const all = new Map<string, string>()
  for (const [name, p] of peopleOf(meta).entries()) all.set(name, p.color)
  for (const p of online) all.set(p.name, p.color)
  for (const doc of docs) for (const t of commentsOf(doc).values()) all.set(t.get('author') as string, t.get('color') as string)
  all.delete(me)
  return [...all].map(([name, color]) => ({ name, color })).sort((a, b) => a.name.localeCompare(b.name))
}

/** People matching what was typed after `@`. */
export const filterPeople = (people: Person[], query: string) => people.filter((p) => p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))

/** An unfinished mention right before the caret: `@Ив` or `@[Иван Пе`. */
export function typedMention(before: string): { from: number; query: string } | null {
  const m = /(?<![\p{L}\p{N}_])@(\[[^\]\n]*|[\p{L}\p{N}_.-]*)$/u.exec(before)
  return m ? { from: m.index, query: m[1].replace(/^\[/, '') } : null
}

const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length - 1

/** Where `me` is mentioned in one note: its text (time = `editedAt`) and its comments and replies. */
export function mentionItems(docId: string, doc: Y.Doc, me: string, editedAt = 0): MentionItem[] {
  const text = doc.getText('text').toString()
  const items: MentionItem[] = []
  const lines = text.split('\n')
  for (const m of mentionsIn(text)) {
    if (!same(m.name, me)) continue
    const line = lineAt(text, m.index)
    const snippet = lines[line].trim()
    const key = `${docId}/t/${snippet}`
    if (!items.some((i) => i.key === key)) items.push({ key, docId, at: editedAt, line, snippet, inComment: false })
  }
  for (const map of commentsOf(doc).values()) {
    const t = map.toJSON() as Thread
    const range = rangeOf(doc, t)
    const line = range ? lineAt(text, range.from) : 0
    const posts = [{ author: t.author, at: t.at, text: t.text }, ...(t.replies ?? [])]
    for (const p of posts) {
      if (mentions(p.text, me)) items.push({ key: `${docId}/c/${t.id}/${p.at}`, docId, at: p.at, line, snippet: p.text, author: p.author, inComment: true })
    }
  }
  return items
}

// ---------- unread (personal, localStorage) ----------

const UNREAD = 'bedrock.mentions.unread'
const listeners = new Set<() => void>()
let unreadCache: string[] | null = null
export const subscribeUnread = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export function unread(): string[] {
  if (!unreadCache) {
    try {
      unreadCache = JSON.parse(localStorage.getItem(UNREAD) ?? '[]') as string[]
    } catch {
      unreadCache = []
    }
  }
  return unreadCache
}
export function setUnread(keys: string[]) {
  unreadCache = keys
  localStorage.setItem(UNREAD, JSON.stringify(keys))
  listeners.forEach((l) => l())
}

// ---------- watching for new mentions ----------

type VaultLike = {
  meta: Y.Doc
  list(): { id: string; path: string }[]
  doc(id: string): Y.Doc | undefined
  subscribe(l: () => void): () => void
  client: { awareness: { getLocalState(): Record<string, unknown> | null } }
}

let onOpen: ((id: string, line: number) => void) | null = null
/** How a notification click opens the note (set by the mentions panel, which has the app context). */
export const setMentionOpener = (open: (id: string, line: number) => void) => void (onOpen = open)

/**
 * Call once after vault.start(): records us in the people list, then marks mentions of `me` that colleagues add
 * while the app runs as unread and shows a desktop notification. Returns a stop function.
 */
export function startCollab(vault: VaultLike, me: string): () => void {
  const user = vault.client.awareness.getLocalState()?.user as Person | undefined
  touchPerson(vault.meta, me, user?.color ?? '')
  const watched = new Map<string, () => void>()
  const watch = (id: string, doc: Y.Doc) => {
    // shortcut: a note whose first content arrives from the server (new device, a colleague's new note) is taken
    // as already known, so old mentions do not all notify at once; mentions in later edits notify
    let seen: Set<string> | null = doc.store.clients.size ? new Set(mentionItems(id, doc, me).map((i) => i.key)) : null
    let remote = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      const items = mentionItems(id, doc, me)
      const fresh = seen && remote ? items.filter((i) => !seen!.has(i.key) && i.author !== me) : []
      seen = new Set(items.map((i) => i.key))
      remote = false
      if (!fresh.length) return
      setUnread([...new Set([...unread(), ...fresh.map((i) => i.key)])])
      const path = vault.list().find((n) => n.id === id)?.path ?? ''
      const n = new Notification(tx("Вас упомянули: {0}", path.replace(/\.md$/, '')), { body: fresh[0].snippet })
      n.onclick = () => onOpen?.(id, fresh[0].line)
    }
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === 'remote') remote = true
      clearTimeout(timer)
      timer = setTimeout(check, 1500) // a colleague types the name a letter at a time
    }
    doc.on('update', onUpdate)
    watched.set(id, () => (clearTimeout(timer), doc.off('update', onUpdate)))
  }
  const scan = () => {
    for (const { id } of vault.list()) {
      const doc = vault.doc(id)
      if (doc && !watched.has(id)) watch(id, doc)
    }
    for (const [id, stop] of watched) if (!vault.doc(id)) (stop(), watched.delete(id))
  }
  scan()
  const unsubscribe = vault.subscribe(scan)
  return () => {
    unsubscribe()
    watched.forEach((stop) => stop())
  }
}
