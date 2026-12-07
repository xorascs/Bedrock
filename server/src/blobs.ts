export type BlobRow = { hash: string; created: number }
export type HashRef = { hash?: string }
export type HistoryEntry = { seq: number; author: string; started: number; ended: number; before: string; after: string }

const SHA256_RE = /^[0-9a-f]{64}$/

/** R2 object key for an attachment belonging to `vault`. */
export const blobKey = (vault: string, hash: string) => `${vault}/blobs/${hash}`

/** Extracts the SHA-256 hash from a vault's R2 blob key, or null for unrelated keys. */
export function blobHashFromKey(vault: string, key: string): string | null {
  const prefix = `${vault}/blobs/`
  if (!key.startsWith(prefix)) return null
  const hash = key.slice(prefix.length)
  return SHA256_RE.test(hash) ? hash : null
}

/** R2 object key for a document's version history JSON array. */
export const historyKey = (vault: string, doc: string) => `${vault}/history/${doc}.json`

/** Merges a saved change into a document's history (newest first), replacing same `seq` and capping to `keep`. */
export function mergeHistory(existing: Iterable<HistoryEntry>, entry: HistoryEntry, keep: number): HistoryEntry[] {
  const bySeq = new Map<number, HistoryEntry>()
  for (const row of existing) bySeq.set(row.seq, row)
  bySeq.set(entry.seq, entry)
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, keep)
}

/** Unreferenced blobs older than `cutoff` ms (protects in-flight uploads whose meta entry has not arrived yet). */
export function deadBlobHashes(blobs: Iterable<BlobRow>, refs: Iterable<HashRef>, cutoff: number): string[] {
  const live = new Set<string>()
  for (const r of refs) if (r.hash) live.add(r.hash)
  const dead: string[] = []
  for (const b of blobs) if (b.created <= cutoff && !live.has(b.hash)) dead.push(b.hash)
  return dead
}
