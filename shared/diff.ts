import type * as Y from 'yjs'

/** The single changed region between two strings (common prefix and suffix trimmed). */
export function diffRange(prev: string, next: string): { from: number; to: number; insert: string } {
  let from = 0
  while (from < prev.length && from < next.length && prev[from] === next[from]) from++
  let endPrev = prev.length
  let endNext = next.length
  while (endPrev > from && endNext > from && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--
    endNext--
  }
  return { from, to: endPrev, insert: next.slice(from, endNext) }
}

/**
 * Turns `ytext` into `next` (used when a file is changed on disk by another program).
 * shortcut: replaces the one changed region between the common prefix and suffix; a concurrent remote edit inside
 * that region may interleave oddly. Upgrade to diff-match-patch if that shows up in practice.
 */
export function applyTextDiff(ytext: Y.Text, next: string) {
  const { from, to, insert } = diffRange(ytext.toString(), next)
  if (from === to && !insert) return
  ytext.doc!.transact(() => {
    if (to > from) ytext.delete(from, to - from)
    if (insert) ytext.insert(from, insert)
  })
}
