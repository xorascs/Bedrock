// On-demand attachment cache for Bedrock Web App backed by the browser Cache API.
// Blobs are cached by SHA-256 (private, immutable) and exposed to <img>/<audio>/<video>/PDF.js via object URLs.
import { BLOB_CACHE_PREFIX } from './idb.ts'

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus',
  weba: 'audio/webm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
}

export function mimeForPath(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? (MIME_BY_EXT[path.slice(dot + 1).toLowerCase()] ?? 'application/octet-stream') : 'application/octet-stream'
}

export interface SimpleCache {
  match(url: string): Promise<Response | undefined>
  put(url: string, res: Response): Promise<void>
  delete(url: string): Promise<boolean>
}

export function createBlobCache(opts?: {
  openCache?: (name: string) => Promise<SimpleCache | null>
  createUrl?: (blob: Blob) => string
  revokeUrl?: (url: string) => void
}) {
  let vaultId = ''
  const memFallback = new Map<string, Uint8Array>() // used when Cache API is unavailable (e.g. non-secure HTTP dev origin)
  const urls = new Map<string, string>() // vault-relative path -> object URL

  const cacheUrl = (hash: string) => `https://bedrock.invalid/_blob/${hash}`
  const openBucket = async (): Promise<SimpleCache | null> => {
    if (!vaultId) return null
    const name = `${BLOB_CACHE_PREFIX}${vaultId}`
    if (opts?.openCache) return opts.openCache(name)
    if (typeof caches === 'undefined') return null
    try {
      return await caches.open(name)
    } catch {
      return null
    }
  }
  const makeUrl = (bytes: Uint8Array, path: string): string => {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blob = new Blob([copy.buffer], { type: mimeForPath(path) })
    const create = opts?.createUrl ?? ((b: Blob) => URL.createObjectURL(b))
    const prev = urls.get(path)
    if (prev) (opts?.revokeUrl ?? ((u: string) => URL.revokeObjectURL(u)))(prev)
    const next = create(blob)
    urls.set(path, next)
    return next
  }

  return {
    open(id: string) {
      if (vaultId !== id) {
        const revoke = opts?.revokeUrl ?? (typeof URL !== 'undefined' ? (u: string) => URL.revokeObjectURL(u) : () => {})
        for (const u of urls.values()) revoke(u)
        urls.clear()
        memFallback.clear()
        vaultId = id
      }
    },
    url(path: string): string {
      return urls.get(path) ?? ''
    },
    renamePath(from: string, to: string) {
      const u = urls.get(from)
      if (u) {
        urls.delete(from)
        urls.set(to, u)
      }
    },
    removePath(path: string) {
      const u = urls.get(path)
      if (u) {
        urls.delete(path)
        ;(opts?.revokeUrl ?? (typeof URL !== 'undefined' ? (x: string) => URL.revokeObjectURL(x) : () => {}))(u)
      }
    },
    async getByHash(hash: string): Promise<Uint8Array | null> {
      const bucket = await openBucket()
      if (bucket) {
        const hit = await bucket.match(cacheUrl(hash))
        if (hit) return new Uint8Array(await hit.arrayBuffer())
      }
      return memFallback.get(hash) ?? null
    },
    async putByHash(hash: string, bytes: Uint8Array, path?: string): Promise<void> {
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const bucket = await openBucket()
      if (bucket) {
        await bucket.put(
          cacheUrl(hash),
          new Response(copy.buffer, {
            headers: {
              'Content-Type': path ? mimeForPath(path) : 'application/octet-stream',
              'Cache-Control': 'private, max-age=31536000, immutable',
            },
          }),
        )
      } else {
        memFallback.set(hash, copy)
      }
      if (path) makeUrl(copy, path)
    },
    /** Ensures an object URL exists for `path` if its `hash` is already cached locally; returns bytes or null. */
    async hydrate(path: string, hash: string): Promise<Uint8Array | null> {
      const bytes = await this.getByHash(hash)
      if (!bytes) return null
      if (!urls.has(path)) makeUrl(bytes, path)
      return bytes
    },
    async deleteVaultBucket(id: string): Promise<void> {
      if (id === vaultId) {
        for (const p of [...urls.keys()]) this.removePath(p)
        memFallback.clear()
      }
      if (typeof caches !== 'undefined') {
        try {
          await caches.delete(`${BLOB_CACHE_PREFIX}${id}`)
        } catch {}
      }
    },
  }
}
