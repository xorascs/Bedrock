import * as Y from 'yjs'
import * as awarenessProtocol from 'y-protocols/awareness'
import { META, MSG, SYNC, decodeMessage, encodeAwareness, encodeSync, isEmptyUpdate } from './protocol.ts'

export type Status = 'connecting' | 'online' | 'offline'

const BATCH_MS = 300 // collect keystrokes into one message: the server pays per incoming message
const PING_MS = 30_000
const DEAD_MS = 75_000

/** Keeps a set of Y.Docs in sync with one vault on the server over a single WebSocket. */
export class SyncClient {
  readonly docs = new Map<string, Y.Doc>()
  readonly awareness: awarenessProtocol.Awareness
  status: Status = 'offline'
  /** Name the server knows us by (from the HELLO message). */
  user = ''
  /** The server ignores our edits (a read-only user); from the HELLO message. */
  readOnly = false
  onStatus: (status: Status) => void = () => {}
  /** Called when the server's full answer for a document has been applied. */
  onSynced: (docId: string) => void = () => {}
  /** Called when the server says who we are (`user`, `readOnly`), after each connect. */
  onHello: () => void = () => {}
  /** Called when the server says the vault was deleted there (close code 4004); the client then stays offline. */
  onDeleted: () => void = () => {}

  /** The socket's address, or a function that makes one per connect (Android: with a fresh single-use ticket). */
  private url: string | (() => Promise<string>)
  private ws: WebSocket | null = null
  private pending = new Map<string, Uint8Array[]>()
  private awarenessDirty = false
  private batchTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private retries = 0
  private lastSeen = 0
  private stopped = false

  constructor(url: string | (() => Promise<string>), meta: Y.Doc) {
    this.url = url
    this.awareness = new awarenessProtocol.Awareness(meta)
    // shortcut: the server drops a client's presence when its socket closes, so y-protocols' 15 s renew/expiry timer
    // is off: it would wake the Durable Object every 15 s per client. Revisit if presence ever goes stale.
    clearInterval((this.awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval)
    this.awareness.on('update', (_change: unknown, origin: unknown) => {
      if (origin !== 'local') return
      this.awarenessDirty = true
      this.schedule()
    })
    this.addDoc(META, meta)
  }

  addDoc(id: string, doc: Y.Doc) {
    if (this.docs.has(id)) return
    this.docs.set(id, doc)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      // Offline edits reach the server through the sync handshake on reconnect.
      if (origin === 'remote' || this.status !== 'online' || this.readOnly) return
      const list = this.pending.get(id)
      if (list) list.push(update)
      else this.pending.set(id, [update])
      this.schedule()
    })
    this.sendStep1(id)
  }

  removeDoc(id: string) {
    this.docs.get(id)?.destroy()
    this.docs.delete(id)
    this.pending.delete(id)
  }

  connect() {
    if (this.stopped) return
    this.setStatus('connecting')
    if (typeof this.url === 'string') return this.open(this.url)
    this.url().then(
      (url) => !this.stopped && !this.ws && this.open(url),
      () => (this.setStatus('offline'), this.retry()), // no ticket (offline, signed out): try again later
    )
  }

  /** Connects again after stop() (Android: the app came back from the background). */
  resume() {
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  private open(url: string) {
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      this.retries = 0
      this.lastSeen = Date.now()
      this.setStatus('online')
      for (const id of this.docs.keys()) this.sendStep1(id)
      // Re-set our presence to bump its clock: peers that saw us leave ignore an update with the old clock.
      const presence = this.awareness.getLocalState()
      if (presence !== null) this.awareness.setLocalState(presence)
    }
    ws.onmessage = (ev) => {
      this.lastSeen = Date.now()
      if (ev.data instanceof ArrayBuffer) this.receive(new Uint8Array(ev.data))
    }
    ws.onclose = (ev) => {
      const deleted = ev?.code === 4004 && this.ws === ws
      if (deleted) this.stopped = true // the vault was deleted on the server: reconnecting would upload it again
      this.lost(ws)
      if (deleted) this.onDeleted()
    }
    this.pingTimer ??= setInterval(() => {
      if (this.status !== 'online' || !this.ws) return
      if (Date.now() - this.lastSeen < DEAD_MS) return this.ws.send('ping') // the server answers 'pong' without waking up
      const dead = this.ws
      this.lost(dead)
      dead.close()
    }, PING_MS)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retryTimer)
    clearInterval(this.pingTimer)
    this.pingTimer = undefined // connect() starts it again after resume()
    this.flush()
    const ws = this.ws
    this.ws = null
    ws?.close()
    this.setStatus('offline')
  }

  private lost(ws: WebSocket) {
    if (this.ws !== ws) return
    this.ws = null
    this.pending.clear()
    this.setStatus('offline')
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.awareness.clientID)
    awarenessProtocol.removeAwarenessStates(this.awareness, others, 'remote')
    for (const id of others) this.awareness.meta.delete(id) // so the server's replay of their unchanged state is accepted
    this.retry()
  }

  private retry() {
    if (!this.stopped) this.retryTimer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.retries++, 10_000))
  }

  private receive(data: Uint8Array) {
    try {
      const msg = decodeMessage(data)
      if (msg.type === MSG.HELLO) {
        this.user = msg.user
        this.readOnly = msg.readOnly
        this.onHello()
      } else if (msg.type === MSG.AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, msg.payload, 'remote')
      } else {
        const doc = this.docs.get(msg.docId)
        if (!doc) return // not subscribed yet: the full state comes with our step 1 once the doc is added
        if (msg.sync === SYNC.STEP1) {
          if (this.readOnly) return // the server would drop it anyway
          const update = Y.encodeStateAsUpdate(doc, msg.payload)
          if (!isEmptyUpdate(update)) this.send(encodeSync(msg.docId, SYNC.STEP2, update))
        } else {
          Y.applyUpdate(doc, msg.payload, 'remote')
          if (msg.sync === SYNC.STEP2) this.onSynced(msg.docId)
        }
      }
    } catch (e) {
      console.error('Bedrock: bad message from server', e)
    }
  }

  private sendStep1(id: string) {
    const doc = this.docs.get(id)
    if (doc) this.send(encodeSync(id, SYNC.STEP1, Y.encodeStateVector(doc)))
  }

  private send(data: Uint8Array) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data as Uint8Array<ArrayBuffer>)
  }

  private schedule() {
    this.batchTimer ??= setTimeout(() => this.flush(), BATCH_MS)
  }

  flush() {
    clearTimeout(this.batchTimer)
    this.batchTimer = undefined
    for (const [id, updates] of this.pending) {
      this.send(encodeSync(id, SYNC.UPDATE, updates.length === 1 ? updates[0] : Y.mergeUpdates(updates)))
    }
    this.pending.clear()
    if (this.awarenessDirty) {
      this.awarenessDirty = false
      this.send(encodeAwareness(awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])))
    }
  }

  private setStatus(status: Status) {
    if (this.status === status) return
    this.status = status
    this.onStatus(status)
  }
}
