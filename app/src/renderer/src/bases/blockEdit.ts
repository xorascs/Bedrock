// A rendered block asking its view to change one of its lines (calc sliders); no UI imports, so tests and views share it.

/**
 * Asks the view holding the block to replace one line of it (a slider released). Live Preview and Reading listen for
 * it and write only if the block is still as rendered; elsewhere (embeds, read-only, PDF) nobody listens and the value stays local.
 */
export type BlockEdit = { source: string; from: string; to: string }
export const BLOCK_EDIT = 'bd-block-edit'

/** Where in `text` the edit goes: the one line equal to `from` inside the one copy of the block; null when ambiguous or gone. */
export function locateBlockEdit(text: string, edit: BlockEdit): { from: number; to: number; insert: string } | null {
  let lo = 0, hi = text.length
  const at = text.indexOf(edit.source)
  if (at >= 0 && at === text.lastIndexOf(edit.source)) [lo, hi] = [at, at + edit.source.length]
  else if (at >= 0) return null // the same block twice: don't guess
  // (not found as is: an indented block, rendered dedented; then the line must be unique in the whole note)
  const hits: number[] = []
  let pos = lo
  for (const line of text.slice(lo, hi).split('\n')) {
    if (line.trim() === edit.from) hits.push(pos + line.indexOf(edit.from))
    pos += line.length + 1
  }
  return hits.length === 1 ? { from: hits[0], to: hits[0] + edit.from.length, insert: edit.to } : null
}
