// IndexedDB local storage for Bedrock Web App: stores vault list, non-secret prefs, Yjs BDRST delta snapshots,
// and note/attachment metadata so reloads (F5) fetch only deltas from the Cloudflare Durable Object.
// Secrets (access keys, Google tokens) are NEVER stored here or in localStorage.
import { vaultPathOk } from '../../app/src/main/vaultPaths.ts'

export const DB_NAME = 'bedrock-web-v1'
export const BLOB_CACHE_PREFIX = 'bedrock-blobs-'

export type StoreName = 'meta' | 'states' | 'files'
export type StoredFileRec = { text?: string; hash?: string; size: number; ctime: number; mtime: number }

export interface KvBackend {
  get<T>(store: StoreName, key: string): Promise<T | undefined>
  set(store: StoreName, key: string, value: unknown): Promise<void>
  del(store: StoreName, key: string): Promise<void>
  entries<T>(store: StoreName, prefix: string): Promise<[string, T][]>
  deletePrefix(store: StoreName, prefix: string): Promise<void>
  wipeAll(): Promise<void>
}

/** Pure in-memory backend for unit tests (mirrors IndexedDB store/prefix semantics). */
export function createMemoryBackend(): KvBackend {
  const stores: Record<StoreName, Map<string, unknown>> = { meta: new Map(), states: new Map(), files: new Map() }
  return {
    async get<T>(store: StoreName, key: string) {
      return stores[store].get(key) as T | undefined
    },
    async set(store: StoreName, key: string, value: unknown) {
      stores[store].set(key, value)
    },
    async del(store: StoreName, key: string) {
      stores[store].delete(key)
    },
    async entries<T>(store: StoreName, prefix: string) {
      const out: [string, T][] = []
      for (const [k, v] of stores[store]) if (k.startsWith(prefix)) out.push([k, v as T])
      return out
    },
    async deletePrefix(store: StoreName, prefix: string) {
      for (const k of [...stores[store].keys()]) if (k.startsWith(prefix)) stores[store].delete(k)
    },
    async wipeAll() {
      stores.meta.clear()
      stores.states.clear()
      stores.files.clear()
    },
  }
}

/** Browser IndexedDB backend (3 object stores: meta, states, files). */
export function createIndexedDbBackend(dbName = DB_NAME): KvBackend {
  let dbPromise: Promise<IDBDatabase> | null = null
  const open = () =>
    (dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
        if (!db.objectStoreNames.contains('states')) db.createObjectStore('states')
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
    }))

  const tx = async <T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode)
      const req = fn(t.objectStore(store))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
    })
  }

  return {
    get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
    set: async (store, key, value) => {
      await tx(store, 'readwrite', (s) => s.put(value, key))
    },
    del: async (store, key) => {
      await tx(store, 'readwrite', (s) => s.delete(key))
    },
    async entries<T>(store: StoreName, prefix: string) {
      const db = await open()
      return new Promise<[string, T][]>((resolve, reject) => {
        const out: [string, T][] = []
        const range = prefix ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : undefined
        const req = db.transaction(store, 'readonly').objectStore(store).openCursor(range)
        req.onsuccess = () => {
          const cur = req.result
          if (!cur) return resolve(out)
          out.push([String(cur.key), cur.value as T])
          cur.continue()
        }
        req.onerror = () => reject(req.error ?? new Error('IndexedDB cursor failed'))
      })
    },
    async deletePrefix(store: StoreName, prefix: string) {
      const db = await open()
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction(store, 'readwrite')
        const s = t.objectStore(store)
        const range = prefix ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : undefined
        const req = s.openCursor(range)
        req.onsuccess = () => {
          const cur = req.result
          if (!cur) return
          cur.delete()
          cur.continue()
        }
        t.oncomplete = () => resolve()
        t.onerror = () => reject(t.error ?? new Error('IndexedDB deletePrefix failed'))
      })
    },
    async wipeAll() {
      if (dbPromise) {
        const db = await dbPromise.catch(() => null)
        db?.close()
        dbPromise = null
      }
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(dbName)
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
      })
    },
  }
}

/** True when `idleDays > 0` and the last recorded activity is older than `idleDays` days. */
export function isIdleExpired(lastActive: number | undefined, idleDays: number, now = Date.now()): boolean {
  return idleDays > 0 && typeof lastActive === 'number' && lastActive > 0 && now - lastActive > idleDays * 86_400_000
}

/** Wipes IndexedDB, Cache API attachment buckets, sessionStorage secrets, and bedrock.* localStorage entries. */
export async function wipeAllBrowserData(kv: KvBackend, opts?: { caches?: CacheStorage; session?: Storage; local?: Storage }) {
  await kv.wipeAll().catch(() => {})
  const cacheStorage = opts?.caches ?? (typeof caches !== 'undefined' ? caches : undefined)
  if (cacheStorage) {
    try {
      const names = await cacheStorage.keys()
      await Promise.all(names.filter((n) => n.startsWith(BLOB_CACHE_PREFIX)).map((n) => cacheStorage.delete(n)))
    } catch {}
  }
  const sess = opts?.session ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)
  try {
    sess?.clear()
  } catch {}
  const loc = opts?.local ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (loc) {
    try {
      for (const k of Object.keys(loc)) if (k.startsWith('bedrock.')) loc.removeItem(k)
    } catch {}
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Per-vault file metadata + Yjs state snapshots backed by `KvBackend` (IndexedDB in browsers). */
export function createVaultStore(kv: KvBackend) {
  let vaultId = ''
  let allTypes = false
  const fPrefix = () => `${vaultId}:`
  const fKey = (rel: string) => `${vaultId}:${rel}`
  const sKey = (id: string) => `${vaultId}:${id}`
  const check = (rel: string) => {
    const clean = rel.replace(/^\/+/, '')
    if (!vaultId) throw new Error('Vault is not open')
    if (!vaultPathOk(clean, allTypes)) throw new Error(`Invalid vault path: ${rel}`)
    return clean
  }

  return {
    open(id: string) {
      vaultId = id
    },
    currentId: () => vaultId,
    setAllTypes(on: boolean) {
      allTypes = on
    },
    async list(): Promise<string[]> {
      if (!vaultId) return []
      const prefix = fPrefix()
      const rows = await kv.entries<StoredFileRec>('files', prefix)
      return rows
        .map(([k]) => k.slice(prefix.length))
        .filter((p) => vaultPathOk(p, allTypes))
        .sort()
    },
    async read(rel: string): Promise<string | null> {
      const p = check(rel)
      const rec = await kv.get<StoredFileRec>('files', fKey(p))
      return typeof rec?.text === 'string' ? rec.text : null
    },
    async write(rel: string, text: string): Promise<void> {
      const p = check(rel)
      const prev = await kv.get<StoredFileRec>('files', fKey(p))
      const now = Date.now()
      const size = new TextEncoder().encode(text).byteLength
      await kv.set('files', fKey(p), { text, size, ctime: prev?.ctime ?? now, mtime: now } satisfies StoredFileRec)
    },
    async putBinaryMeta(rel: string, hash: string, size: number): Promise<void> {
      const p = check(rel)
      const prev = await kv.get<StoredFileRec>('files', fKey(p))
      const now = Date.now()
      await kv.set('files', fKey(p), { hash, size, ctime: prev?.ctime ?? now, mtime: now } satisfies StoredFileRec)
    },
    async getMeta(rel: string): Promise<StoredFileRec | null> {
      const p = check(rel)
      return (await kv.get<StoredFileRec>('files', fKey(p))) ?? null
    },
    async stats(): Promise<Record<string, { ctime: number; mtime: number; size: number }>> {
      if (!vaultId) return {}
      const prefix = fPrefix()
      const rows = await kv.entries<StoredFileRec>('files', prefix)
      const out: Record<string, { ctime: number; mtime: number; size: number }> = {}
      for (const [k, rec] of rows) {
        const p = k.slice(prefix.length)
        if (vaultPathOk(p, allTypes)) out[p] = { ctime: rec.ctime, mtime: rec.mtime, size: rec.size }
      }
      return out
    },
    async rename(from: string, to: string): Promise<void> {
      const a = check(from)
      const b = check(to)
      if (a === b) return
      const existing = await kv.get<StoredFileRec>('files', fKey(b))
      if (existing) throw new Error('Target already exists')
      const rec = await kv.get<StoredFileRec>('files', fKey(a))
      if (!rec) return
      await kv.set('files', fKey(b), { ...rec, mtime: Date.now() })
      await kv.del('files', fKey(a))
    },
    async trash(rel: string): Promise<void> {
      const p = check(rel)
      await kv.del('files', fKey(p))
    },
    async readState(docId: string): Promise<Uint8Array | null> {
      if (!vaultId || !/^[\w-]{1,80}$/.test(docId)) return null
      const v = await kv.get<Uint8Array | ArrayBuffer>('states', sKey(docId))
      if (!v) return null
      return v instanceof Uint8Array ? v : new Uint8Array(v)
    },
    async writeState(docId: string, state: Uint8Array): Promise<void> {
      if (!vaultId || !/^[\w-]{1,80}$/.test(docId)) return
      await kv.set('states', sKey(docId), new Uint8Array(state))
    },
    async deleteState(docId: string): Promise<void> {
      if (!vaultId || !/^[\w-]{1,80}$/.test(docId)) return
      await kv.del('states', sKey(docId))
    },
    async deleteVault(id: string): Promise<void> {
      await kv.deletePrefix('files', `${id}:`)
      await kv.deletePrefix('states', `${id}:`)
    },
  }
}
