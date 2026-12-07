import { DurableObject } from 'cloudflare:workers'
import * as Y from 'yjs'
import { applyCanvasJson, canvasToJson } from '../../shared/canvas.ts'
import { applyTextDiff } from '../../shared/diff.ts'
import {
  META,
  MSG,
  SYNC,
  awarenessRemoval,
  decodeMessage,
  encodeAwareness,
  encodeHello,
  encodeSync,
  isEmptyUpdate,
} from '../../shared/protocol.ts'
import { handleApi, handleMcp, type Store } from './api.ts'
import { type AdminUser, authenticate, type DynamicUser, staticGoogleUsers, validateAdminUser } from './auth.ts'
import { deadBlobHashes } from './blobs.ts'
import { isAllowedSocketOrigin, preflight, withCors } from './cors.ts'
import { pathError, stableJson } from './notes.ts'
import { serveSite, Site, type SiteInput, type SiteSettings } from './site.ts'
import { makeTicket, readTicket } from './tickets.ts'

// Free plan allows 100k written rows a day, so edits are written at most this often per document.
const FLUSH_MS = 10_000
// Encodings of an empty Y.Doc (a Y.Doc can't be created at module scope in Workers: it needs random numbers).
const EMPTY_UPDATE = new Uint8Array([0, 0])
const EMPTY_STATE_VECTOR = new Uint8Array([0])

type Attachment = { user: string; ro?: boolean; awareness?: Uint8Array }
type FileEntry = { path: string; hash?: string }
type TrashEntry = FileEntry & { deletedAt: number; by: string }

// Shared settings maps of the meta doc whose changes are kept like file history, as "meta:<name>".
const SETTINGS_MAPS = ['settings', 'snippets', 'corePlugins', 'publish', 'propertyTypes']
/** A meta map as plain JSON ({} when missing, or when another kind of shared type has that name). */
function mapJson(doc: Y.Doc, name: string): Record<string, unknown> {
  try {
    return doc.getMap(name).toJSON()
  } catch {
    return {}
  }
}

// Version history: per file, the last few "changes". A change is one person's edits in a row: it ends when
// someone else edits the file or after a pause. Stored as the text before and after, so clients show a diff.
const HISTORY_KEEP = 5
const CHANGE_GAP_MS = 2 * 60_000
const HISTORY_WRITE_MS = 60_000 // the open change is saved at most this often (Free plan row writes)
const HISTORY_MAX_CHARS = 700_000 // before + after must fit one SQLite row (2 MB)
type Change = { seq: number; author: string; started: number; ended: number; before: string; written: number }

/** A document as its file reads: a note's text, or a canvas as Obsidian's JSON. */
const contentOf = (doc: Y.Doc) => (doc.share.has('nodes') || doc.share.has('edges') ? canvasToJson(doc) : doc.getText('text').toString())

// Attachments (images, PDF, audio, video) are stored by the SHA-256 of their bytes, in 1 MB rows (SQLite rows max out at 2 MB).
// shortcut: kept in the vault object's SQLite because R2 is not enabled on the account; move to R2 if the vault outgrows
// the Free plan's Durable Object storage.
const MAX_BLOB = 50 * 1024 * 1024
const CHUNK = 1024 * 1024
const HASH = /^[0-9a-f]{64}$/
const BLOB_GRACE_MS = 60 * 60_000 // never prune a freshly uploaded blob while its meta entry may still be in flight
const BLOB_GC_MS = 60 * 60_000 // throttle GC during active editing (always runs when the last client disconnects)

export default {
  async fetch(req, env, ctx): Promise<Response> {
    return preflight(req, env) ?? withCors(req, await route(req, env, ctx), env)
  },
} satisfies ExportedHandler<Env>

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const pathname = new URL(req.url).pathname
  const headers = new Headers(req.headers)
  headers.delete('X-User') // the object trusts these: only set here, after authentication
  headers.delete('X-Role')
  const toVault = (vault: string) => env.VAULT.get(env.VAULT.idFromName(vault)).fetch(new Request(req, { headers }))
  const adminStub = () => env.VAULT.get(env.VAULT.idFromName(':admin')) // ':' cannot match [\w-] vault routes
  const lookupUser = async (email: string): Promise<DynamicUser | null> => {
    const res = await adminStub().fetch(`https://admin/_admin/lookup?email=${encodeURIComponent(email)}`)
    return res.ok ? ((await res.json()) as DynamicUser) : null
  }

  // Admin panel API: manage dynamic Google user whitelist (owner only via ADMIN_EMAILS secret).
  if (pathname === '/admin/users') {
    const who = await authenticate(req, env, 'USER_', undefined, lookupUser)
    if (!who) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (!who.isAdmin) return Response.json({ error: 'Forbidden' }, { status: 403 })
    if (req.method === 'GET') {
      const dyn = (await (await adminStub().fetch('https://admin/_admin/users')).json()) as AdminUser[]
      return Response.json({ users: [...staticGoogleUsers(env), ...dyn] })
    }
    if (req.method === 'POST') {
      const check = validateAdminUser(await req.json().catch(() => null))
      if (!check.ok) return Response.json({ error: check.error }, { status: 400 })
      await adminStub().fetch('https://admin/_admin/users', { method: 'POST', body: JSON.stringify(check.user) })
      return Response.json({ ok: true })
    }
    if (req.method === 'DELETE') {
      const email = new URL(req.url).searchParams.get('email')?.trim().toLowerCase() ?? ''
      if (!email) return Response.json({ error: 'Bad email' }, { status: 400 })
      await adminStub().fetch(`https://admin/_admin/users?email=${encodeURIComponent(email)}`, { method: 'DELETE' })
      return Response.json({ ok: true })
    }
    return new Response('Method not allowed', { status: 405 })
  }

  // Public site: no key, the object decides what is published.
  const site = pathname.match(/^\/site\/([\w-]{1,64})(?:\/.*)?$/)
  if (site) {
    // Visitors and crawlers must not keep the vault object awake (the Free plan counts its hours): open pages are
    // kept in Cloudflare's edge cache for their max-age. shortcut: the Cache API works only on a custom domain,
    // not on *.workers.dev; there "Не показывать в поисковиках" is the protection.
    const cacheable = req.method === 'GET' && !req.headers.get('Cookie')
    const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default
    const hit = cacheable && cache ? await cache.match(req) : undefined
    if (hit) return hit
    const res = await toVault(site[1])
    if (cacheable && cache && res.ok && res.headers.get('Cache-Control')?.startsWith('public')) ctx.waitUntil(cache.put(req, res.clone()))
    return res
  }

  // REST API and MCP: API tokens (secrets TOKEN_<name>).
  const api = pathname.match(/^\/(?:api\/([\w-]{1,64})\/.+|mcp\/([\w-]{1,64}))$/)
  if (api) {
    const who = await authenticate(req, env, 'TOKEN_', api[1] ?? api[2])
    if (!who) return Response.json({ error: 'Unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
    headers.set('X-User', who.name)
    if (who.readOnly) headers.set('X-Role', 'ro')
    return toVault(api[1] ?? api[2])
  }

  const route = pathname.match(/^\/v\/([\w-]{1,64})(?:\/blob\/([0-9a-f]{64})|\/history\/([\w:-]{1,64})|\/(create)|\/(whoami)|\/(ticket)|\/(append))?$/)
  const vault = route?.[1]
  if (!vault) return new Response('Not found', { status: 404 })
  const isWsUpgrade = req.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  // CSWSH guard: reject browser WebSocket upgrades from untrusted origins before waking the Durable Object
  if (isWsUpgrade && !isAllowedSocketOrigin(req, env)) {
    return new Response('Forbidden origin', { status: 403 })
  }
  // A WebSocket from a browser / Android WebView can't carry "Authorization": its ?ticket= is checked by the vault object
  const rawTicket = new URL(req.url).searchParams.get('ticket') ?? ''
  const ticketSocket = isWsUpgrade && !req.headers.get('Authorization') && /^[\w-]{10,512}\.[\w-]{20,128}$/.test(rawTicket)
  if (!route[2] && !route[3] && !route[4] && !route[6] && !route[7] && ticketSocket) return toVault(vault)
  // The app checks a sign-in here without waking the vault object.
  if (route[5]) {
    const who = await authenticate(req, env, 'USER_', vault, lookupUser)
    return who ? Response.json(who) : Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (route[3] && req.method !== 'GET') return new Response('Method not allowed', { status: 405 })
  if ((route[4] || route[6] || route[7]) && req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  if (!route[2] && !route[3] && !route[4] && !route[6] && !route[7] && !isWsUpgrade) return new Response('Expected WebSocket', { status: 426 })
  const who = await authenticate(req, env, 'USER_', vault, lookupUser)
  if (!who) return new Response('Unauthorized', { status: 401 })
  headers.set('X-User', who.name)
  if (who.readOnly) headers.set('X-Role', 'ro')
  return toVault(vault)
}

/**
 * One vault = one object: every document of the vault, its presence and storage live here, so a whole team
 * keeps a single object awake (the Free plan allows ~28 object-hours a day).
 */
export class Vault extends DurableObject<Env> {
  private docs = new Map<string, Y.Doc>() // documents edited since the object woke up
  private dirty = new Set<string>()
  private lastFlush = Date.now()
  private lastBlobGc = 0
  private flushPlanned = false
  /** Docs whose connected clients were asked, since this object woke up, to resend edits that may not have been stored. */
  private recovered = new Set<string>()
  /** The change being made to each document right now. */
  private changes = new Map<string, Change>()
  /** Content of files not open in `docs`, read from storage once per wake (REST API, MCP, site). */
  private storedText = new Map<string, string>()
  /** The public site; dropped on any change to the vault. */
  private siteCache: Site | null = null
  /** WebSocket tickets already used (id → expiry): each opens one socket. Lost on eviction; the 60 s expiry bounds that. */
  private usedTickets = new Map<string, number>()
  /** Notes' paths and texts for the REST API / MCP (search, tags, backlinks); dropped on any change, like the site. */
  private notesCache: { path: string; text: string }[] | null = null

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, state BLOB NOT NULL)')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, chunks INTEGER NOT NULL, created INTEGER NOT NULL DEFAULT 0)')
    if (!ctx.storage.sql.exec<{ name: string }>('PRAGMA table_info(blobs)').toArray().some((c) => c.name === 'created')) {
      ctx.storage.sql.exec('ALTER TABLE blobs ADD COLUMN created INTEGER NOT NULL DEFAULT 0')
    }
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS history (doc TEXT NOT NULL, seq INTEGER NOT NULL, author TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, PRIMARY KEY (doc, seq))',
    )
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS blob_chunks (hash TEXT NOT NULL, i INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (hash, i))')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS allowed_users (email TEXT PRIMARY KEY, name TEXT NOT NULL, read_only INTEGER NOT NULL DEFAULT 0, vaults TEXT NOT NULL DEFAULT \'\', added_at INTEGER NOT NULL DEFAULT 0)')
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')) // keepalive without waking up
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const path = url.pathname
    if (path === '/_admin/lookup' || path === '/_admin/users') return this.adminRoute(req, url)
    const site = path.match(/^\/site\/([\w-]{1,64})(\/.*)?$/)
    if (site) return serveSite(req, site[2] ?? '', this.site(site[1]), (h) => this.readBlob(h), () => this.secret('siteSecret'))
    const api = path.match(/^\/(api|mcp)\/[\w-]{1,64}(?:\/(.+))?$/)
    if (api) return api[1] === 'mcp' ? handleMcp(req, this.store(req)) : handleApi(req, api[2] ?? '', this.store(req))
    const ro = req.headers.get('X-Role') === 'ro'
    // Refusing before the body is read drops the connection, and the client then replays its next request.
    const refuse = async () => (await req.arrayBuffer().catch(() => null), new Response('Read-only', { status: 403 }))
    const hash = path.match(/\/blob\/([0-9a-f]{64})$/)?.[1]
    if (hash) return ro && req.method === 'PUT' ? refuse() : this.blob(req, hash)
    const historyOf = path.match(/\/history\/([\w:-]{1,64})$/)?.[1]
    if (historyOf) return Response.json(this.history(historyOf))
    if (path.endsWith('/create')) return ro ? refuse() : this.createOnce(req)
    if (path.endsWith('/append')) return ro ? refuse() : this.appendNote(req)
    const vault = path.match(/^\/v\/([\w-]{1,64})/)?.[1] ?? ''
    let user = req.headers.get('X-User')
    if (path.endsWith('/ticket')) {
      if (user === null) return new Response('Unauthorized', { status: 401 })
      return Response.json(await makeTicket(await this.secret('ticketSecret'), { vault, user, ro }), {
        headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      })
    }
    let readOnly = ro
    if (user === null) {
      // not signed in by the Worker: only a valid, unused ticket for this vault opens the socket
      const now = Date.now()
      const data = await readTicket(await this.secret('ticketSecret'), url.searchParams.get('ticket') ?? '', vault, now)
      if (!data || this.usedTickets.has(data.id)) return new Response('Unauthorized', { status: 401 })
      for (const [id, exp] of this.usedTickets) if (exp < now) this.usedTickets.delete(id)
      this.usedTickets.set(data.id, data.exp)
      user = data.user
      readOnly = data.ro
    }
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ user, ro: readOnly } satisfies Attachment)
    server.send(encodeHello(user, readOnly))
    for (const ws of this.ctx.getWebSockets()) {
      const peer = ws.deserializeAttachment() as Attachment | null
      if (ws !== server && peer?.awareness) server.send(encodeAwareness(peer.awareness))
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  /** Internal admin user store (only called on the reserved ':admin' object after Worker auth). */
  private async adminRoute(req: Request, url: URL): Promise<Response> {
    const sql = this.ctx.storage.sql
    const toUser = (r: { email: string; name: string; read_only: number; vaults: string }): AdminUser => ({
      email: r.email,
      name: r.name,
      readOnly: !!r.read_only,
      vaults: r.vaults ? r.vaults.split(',').filter(Boolean) : [],
      source: 'panel',
    })
    if (url.pathname === '/_admin/lookup') {
      const email = url.searchParams.get('email')?.toLowerCase() ?? ''
      const row = sql.exec<{ email: string; name: string; read_only: number; vaults: string }>('SELECT email, name, read_only, vaults FROM allowed_users WHERE email = ?', email).toArray()[0]
      return row ? Response.json(toUser(row)) : new Response(null, { status: 404 })
    }
    if (req.method === 'GET') {
      const rows = sql.exec<{ email: string; name: string; read_only: number; vaults: string }>('SELECT email, name, read_only, vaults FROM allowed_users ORDER BY added_at DESC, email ASC').toArray()
      return Response.json(rows.map(toUser))
    }
    if (req.method === 'POST') {
      const u = (await req.json()) as { email: string; name: string; readOnly: boolean; vaults: string[] }
      sql.exec(
        'INSERT OR REPLACE INTO allowed_users (email, name, read_only, vaults, added_at) VALUES (?, ?, ?, ?, ?)',
        u.email,
        u.name,
        u.readOnly ? 1 : 0,
        u.vaults.join(','),
        Date.now(),
      )
      return Response.json({ ok: true })
    }
    if (req.method === 'DELETE') {
      const email = url.searchParams.get('email')?.toLowerCase() ?? ''
      sql.exec('DELETE FROM allowed_users WHERE email = ?', email)
      return Response.json({ ok: true })
    }
    return new Response('Method not allowed', { status: 405 })
  }

  /** GET / HEAD / PUT /v/<vault>/blob/<sha256>. Clients check the hash of what they download. */
  private async blob(req: Request, hash: string): Promise<Response> {
    if (!HASH.test(hash)) return new Response('Bad hash', { status: 400 })
    const sql = this.ctx.storage.sql
    const meta = sql.exec<{ size: number; chunks: number }>('SELECT size, chunks FROM blobs WHERE hash = ?', hash).toArray()[0]
    if (req.method === 'HEAD') return new Response(null, { status: meta ? 200 : 404 })
    if (req.method === 'GET') {
      const out = meta && this.readBlob(hash)
      if (!out) return new Response('Not found', { status: 404 })
      return new Response(out as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' } })
    }
    if (req.method === 'PUT') {
      if (meta) {
        await req.arrayBuffer() // answering before the body is read drops the connection
        sql.exec('UPDATE blobs SET created = ? WHERE hash = ?', Date.now(), hash) // refresh grace window if re-uploaded
        return new Response(null, { status: 200 }) // the same bytes are already stored
      }
      if (Number(req.headers.get('Content-Length') ?? 0) > MAX_BLOB) return new Response('Too large', { status: 413 })
      const bytes = new Uint8Array(await req.arrayBuffer())
      if (!bytes.length || bytes.length > MAX_BLOB) return new Response('Bad size', { status: 413 })
      const chunks = Math.ceil(bytes.length / CHUNK)
      const now = Date.now()
      this.ctx.storage.transactionSync(() => {
        for (let i = 0; i < chunks; i++) sql.exec('INSERT INTO blob_chunks (hash, i, data) VALUES (?, ?, ?)', hash, i, bytes.slice(i * CHUNK, (i + 1) * CHUNK).buffer)
        sql.exec('INSERT INTO blobs (hash, size, chunks, created) VALUES (?, ?, ?, ?)', hash, bytes.length, chunks, now)
      })
      return new Response(null, { status: 201 })
    }
    return new Response('Method not allowed', { status: 405 })
  }

  private readBlob(hash: string): Uint8Array | null {
    const sql = this.ctx.storage.sql
    const meta = sql.exec<{ size: number }>('SELECT size FROM blobs WHERE hash = ?', hash).toArray()[0]
    if (!meta) return null
    const out = new Uint8Array(meta.size)
    let at = 0
    for (const row of sql.exec<{ data: ArrayBuffer }>('SELECT data FROM blob_chunks WHERE hash = ? ORDER BY i', hash)) {
      out.set(new Uint8Array(row.data), at)
      at += row.data.byteLength
    }
    return out
  }

  /** The vault's public site, or null while publishing is off. Rebuilt after any change to the vault. */
  private site(vault: string): Site | null {
    const meta = this.open(META)
    const settings = mapJson(meta, 'publish') as SiteSettings
    if (!settings.enabled) return null
    if (this.siteCache) return this.siteCache
    const updated = new Map(
      this.ctx.storage.sql
        .exec<{ doc: string; t: number }>('SELECT doc, MAX(ended) AS t FROM history GROUP BY doc')
        .toArray()
        .map((r) => [r.doc, r.t]),
    )
    const notes: SiteInput['notes'] = []
    const bases: NonNullable<SiteInput['bases']> = []
    const canvases: NonNullable<SiteInput['canvases']> = []
    const attachments = new Map<string, string>()
    for (const [id, f] of meta.getMap<FileEntry>('files')) {
      if (f.hash) attachments.set(f.path, f.hash)
      else if (f.path.toLowerCase().endsWith('.md')) notes.push({ path: f.path, text: this.textOf(id), updated: updated.get(id) })
      else if (f.path.toLowerCase().endsWith('.base')) bases.push({ path: f.path, text: this.textOf(id), updated: updated.get(id) })
      else if (f.path.toLowerCase().endsWith('.canvas')) canvases.push({ path: f.path, text: this.textOf(id), updated: updated.get(id) })
    }
    this.siteCache = new Site({ base: `/site/${vault}`, settings, notes, bases, canvases, attachments })
    return this.siteCache
  }

  /** Signs site login cookies ('siteSecret') and WebSocket tickets ('ticketSecret'); made once per vault, kept in its storage. */
  private async secret(name: 'siteSecret' | 'ticketSecret'): Promise<string> {
    let secret = await this.ctx.storage.get<string>(name)
    if (!secret) {
      secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
      await this.ctx.storage.put(name, secret)
    }
    return secret
  }

  /** A file's content without keeping its document open (open documents are read live). */
  private textOf(id: string): string {
    const doc = this.docs.get(id)
    if (doc) return contentOf(doc)
    let text = this.storedText.get(id)
    if (text === undefined) {
      const stored = this.load(id)
      const tmp = new Y.Doc()
      if (stored) Y.applyUpdate(tmp, stored)
      text = contentOf(tmp)
      tmp.destroy()
      this.storedText.set(id, text)
    }
    return text
  }

  /** The REST API / MCP view of the vault, acting as the token in the request. */
  private store(req: Request): Store {
    const user = req.headers.get('X-User') ?? ''
    const meta = this.open(META)
    const files = meta.getMap<FileEntry>('files')
    const sql = this.ctx.storage.sql
    return {
      user,
      readOnly: req.headers.get('X-Role') === 'ro',
      timezone: this.env.TIMEZONE || 'UTC',
      files: () => [...files].map(([id, f]) => ({ id, ...f })),
      text: (id) => this.textOf(id),
      blob: (hash) => this.readBlob(hash),
      blobSizes: () => new Map(sql.exec<{ hash: string; size: number }>('SELECT hash, size FROM blobs').toArray().map((r) => [r.hash, r.size])),
      settings: () => mapJson(meta, 'settings'),
      notes: () =>
        (this.notesCache ??= [...files]
          .filter(([, f]) => !f.hash && f.path.toLowerCase().endsWith('.md'))
          .map(([id, f]) => ({ path: f.path, text: this.textOf(id) }))),
      write: (path, text, append) => {
        let id = [...files].find(([, f]) => f.path === path)?.[0]
        const created = !id
        id ??= crypto.randomUUID()
        const doc = this.open(id)
        const before = contentOf(doc)
        const next = append ? before + (before && text && !before.endsWith('\n') ? '\n' : '') + text : text
        if (path.toLowerCase().endsWith('.canvas')) applyCanvasJson(doc, next)
        else applyTextDiff(doc.getText('text'), next) // smallest change: open editors merge it like a colleague's typing
        if (created) meta.transact(() => files.set(id, { path }), 'api')
        this.track(id, user, before, contentOf(doc))
        this.recover(id, Y.encodeStateVector(doc))
        return { id, created }
      },
      remove: (id) => {
        const f = files.get(id)
        if (!f) return
        meta.transact(() => {
          meta.getMap<TrashEntry>('trash').set(id, { ...f, deletedAt: Date.now(), by: user }) // same entry the app writes
          files.delete(id)
        }, 'api')
      },
    }
  }

  webSocketMessage(ws: WebSocket, data: ArrayBuffer | string) {
    if (typeof data === 'string') return
    try {
      const msg = decodeMessage(new Uint8Array(data))
      if (msg.type === MSG.AWARENESS) {
        // Kept on the socket (survives hibernation) to replay to newcomers and to clear when it closes.
        const att = ws.deserializeAttachment() as Attachment
        ws.serializeAttachment({ ...att, awareness: msg.payload.slice() } satisfies Attachment)
        this.broadcast(encodeAwareness(msg.payload), ws)
      } else if (msg.type === MSG.SYNC) {
        this.sync(ws, msg.docId, msg.sync, msg.payload)
      }
    } catch (e) {
      console.error('bad message', e)
    }
    if (this.dirty.size && Date.now() - this.lastFlush > FLUSH_MS) this.flush()
  }

  webSocketClose(ws: WebSocket) {
    try {
      ws.close(1000, 'bye') // complete the closing handshake, or the client waits ~10 s to notice
    } catch {
      // already closed by the runtime
    }
    this.disconnect(ws)
  }

  webSocketError(ws: WebSocket) {
    this.disconnect(ws)
  }

  private sync(ws: WebSocket, id: string, type: number, payload: Uint8Array) {
    if (type === SYNC.STEP1) {
      // Answer with what the client lacks, then ask for what we lack.
      const doc = this.docs.get(id)
      const stored = doc ? null : this.load(id)
      const update = doc ? Y.encodeStateAsUpdate(doc, payload) : stored ? Y.diffUpdate(stored, payload) : EMPTY_UPDATE
      const vector = doc ? Y.encodeStateVector(doc) : stored ? Y.encodeStateVectorFromUpdate(stored) : EMPTY_STATE_VECTOR
      ws.send(encodeSync(id, SYNC.STEP2, update))
      ws.send(encodeSync(id, SYNC.STEP1, vector))
      if (!doc) this.recover(id, vector, ws) // storage may be behind: whoever has more sends it, and we pass it on
      return
    }
    const att = ws.deserializeAttachment() as Attachment
    if (att.ro || isEmptyUpdate(payload)) return // read-only users still get data (step 1 above), their edits are dropped
    const doc = this.open(id)
    if (id === META) {
      const before = SETTINGS_MAPS.map((name) => stableJson(mapJson(doc, name)))
      Y.applyUpdate(doc, payload, ws)
      SETTINGS_MAPS.forEach((name, i) => this.track(`meta:${name}`, att.user, before[i], stableJson(mapJson(doc, name))))
    } else {
      const before = contentOf(doc)
      Y.applyUpdate(doc, payload, ws)
      this.track(id, att.user, before, contentOf(doc))
    }
    this.recover(id, Y.encodeStateVector(doc))
  }

  /** What a history entry's id holds now: a file's content, or "meta:<map>" settings as stable JSON. */
  private current(id: string): string | undefined {
    if (id.startsWith('meta:')) {
      const meta = this.docs.get(META)
      return meta && stableJson(mapJson(meta, id.slice(5)))
    }
    const doc = this.docs.get(id)
    return doc && contentOf(doc)
  }

  /**
   * Edits not yet stored are lost when the object is evicted (after ~10 s of quiet); the connected clients still have
   * them. So the first time a doc is touched after waking up, everyone is asked for what the server lacks.
   */
  private recover(id: string, vector: Uint8Array, except?: WebSocket) {
    if (this.recovered.has(id)) return
    this.recovered.add(id)
    this.broadcast(encodeSync(id, SYNC.STEP1, vector), except)
  }

  /** Adds an edit by `author` to the file's history (`before`: the text just before it). Resent edits change nothing. */
  private track(id: string, author: string, before: string, after: string) {
    if (after === before) return
    const now = Date.now()
    const open = this.changes.get(id)
    if (open && open.author === author && now - open.ended < CHANGE_GAP_MS) {
      open.ended = now
      return
    }
    if (open) this.saveChange(id, open, before) // someone else's change ends where this edit starts
    const last = this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM history WHERE doc = ?', id).toArray()[0]?.seq ?? 0
    this.changes.set(id, { seq: Math.max(last, open?.seq ?? 0) + 1, author, started: now, ended: now, before, written: 0 })
  }

  private saveChange(id: string, c: Change, after: string) {
    c.written = Date.now()
    if (c.before === after || c.before.length + after.length > HISTORY_MAX_CHARS) return
    const sql = this.ctx.storage.sql
    sql.exec('INSERT OR REPLACE INTO history (doc, seq, author, started, ended, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)', id, c.seq, c.author, c.started, c.ended, c.before, after)
    sql.exec('DELETE FROM history WHERE doc = ? AND seq <= ?', id, c.seq - HISTORY_KEEP)
  }

  /**
   * POST /v/<vault>/create {id, path}: adds the file to the vault unless a file already has that path, and says which
   * id wins. The object handles one request at a time, so two people creating "today" at once get one note.
   */
  private async createOnce(req: Request): Promise<Response> {
    const body = (await req.json().catch(() => null)) as { id?: unknown; path?: unknown } | null
    const id = body?.id
    const path = body?.path
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || typeof path !== 'string' || !path || path.length > 1024) {
      return new Response('Bad request', { status: 400 })
    }
    const meta = this.open(META)
    const files = meta.getMap<{ path: string }>('files')
    for (const [existing, f] of files) if (f?.path === path) return Response.json({ id: existing, created: false })
    meta.transact(() => files.set(id, { path }), 'server')
    return Response.json({ id, created: true })
  }

  /**
   * POST /v/<vault>/append {path, text}: appends a Markdown note snippet (used by Android Quick Capture / WorkManager)
   * using the same CRDT diff path as the REST API so connected clients see it live.
   */
  private async appendNote(req: Request): Promise<Response> {
    const body = (await req.json().catch(() => null)) as { path?: unknown; text?: unknown } | null
    const path = typeof body?.path === 'string' ? body.path.trim() : ''
    const text = typeof body?.text === 'string' ? body.text : ''
    if (!path || !path.toLowerCase().endsWith('.md') || pathError(path) || !text.trim() || text.length > 200_000) {
      return new Response('Bad request', { status: 400 })
    }
    return Response.json(this.store(req).write(path, text, true))
  }

  /** The file's last changes, newest first (the one in progress included). */
  private history(id: string) {
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; author: string; started: number; ended: number; before: string; after: string }>('SELECT seq, author, started, ended, before, after FROM history WHERE doc = ? ORDER BY seq DESC', id)
      .toArray()
    const open = this.changes.get(id)
    const after = this.current(id)
    if (open && after !== undefined) {
      const current = { seq: open.seq, author: open.author, started: open.started, ended: open.ended, before: open.before, after }
      return [current, ...rows.filter((r) => r.seq !== open.seq)].slice(0, HISTORY_KEEP)
    }
    return rows.slice(0, HISTORY_KEEP)
  }

  /** Store changes 5 s after they arrive: before the object can be evicted, in one write per changed doc. */
  async alarm() {
    this.flush()
  }

  private open(id: string): Y.Doc {
    let doc = this.docs.get(id)
    if (doc) return doc
    doc = new Y.Doc()
    const stored = this.load(id)
    if (stored) Y.applyUpdate(doc, stored)
    this.storedText.delete(id)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.dirty.add(id)
      this.siteCache = null
      this.notesCache = null
      if (!this.flushPlanned) {
        this.flushPlanned = true
        void this.ctx.storage.setAlarm(Date.now() + 5000)
      }
      this.broadcast(encodeSync(id, SYNC.UPDATE, update), origin as WebSocket)
    })
    this.docs.set(id, doc)
    return doc
  }

  private load(id: string): Uint8Array | null {
    const row = this.ctx.storage.sql.exec<{ state: ArrayBuffer }>('SELECT state FROM docs WHERE id = ?', id).toArray()[0]
    return row ? new Uint8Array(row.state) : null
  }

  private flush(all = false) {
    const metaDirty = this.dirty.has(META)
    for (const id of this.dirty) {
      const doc = this.docs.get(id)
      if (doc) this.ctx.storage.sql.exec('INSERT OR REPLACE INTO docs (id, state) VALUES (?, ?)', id, Y.encodeStateAsUpdate(doc).slice().buffer)
    }
    for (const [id, c] of this.changes) {
      const now = this.current(id)
      if (now !== undefined && c.written < c.ended && (all || Date.now() - c.written > HISTORY_WRITE_MS)) this.saveChange(id, c, now)
    }
    this.dirty.clear()
    this.lastFlush = Date.now()
    this.flushPlanned = false
    if (all || (metaDirty && this.lastFlush - this.lastBlobGc >= BLOB_GC_MS)) this.pruneBlobs()
  }

  /** Removes blobs no longer referenced by any active or trashed file once past the upload grace window. */
  private pruneBlobs() {
    const now = Date.now()
    this.lastBlobGc = now
    const sql = this.ctx.storage.sql
    const cutoff = now - BLOB_GRACE_MS
    const candidates = sql.exec<{ hash: string; created: number }>('SELECT hash, created FROM blobs WHERE created <= ?', cutoff).toArray()
    if (!candidates.length) return
    if (!this.docs.has(META) && !this.load(META)) return // never prune before META exists
    const meta = this.open(META)
    const refs = [...meta.getMap<FileEntry>('files').values(), ...meta.getMap<TrashEntry>('trash').values()]
    const dead = deadBlobHashes(candidates, refs, cutoff)
    if (!dead.length) return
    this.ctx.storage.transactionSync(() => {
      for (const hash of dead) {
        sql.exec('DELETE FROM blob_chunks WHERE hash = ?', hash)
        sql.exec('DELETE FROM blobs WHERE hash = ?', hash)
      }
    })
  }

  private disconnect(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null
    if (att?.awareness) this.broadcast(encodeAwareness(awarenessRemoval(att.awareness)), ws)
    if (!this.ctx.getWebSockets().some((s) => s !== ws)) this.flush(true)
  }

  private broadcast(msg: Uint8Array, except?: WebSocket) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue
      try {
        ws.send(msg)
      } catch {
        // closing socket; its close handler cleans up
      }
    }
  }
}
