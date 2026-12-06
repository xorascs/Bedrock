export type BlobRow = { hash: string; created: number }
export type HashRef = { hash?: string }

/** Unreferenced blobs older than `cutoff` ms (protects in-flight uploads whose meta entry has not arrived yet). */
export function deadBlobHashes(blobs: Iterable<BlobRow>, refs: Iterable<HashRef>, cutoff: number): string[] {
  const live = new Set<string>()
  for (const r of refs) if (r.hash) live.add(r.hash)
  const dead: string[] = []
  for (const b of blobs) if (b.created <= cutoff && !live.has(b.hash)) dead.push(b.hash)
  return dead
}
