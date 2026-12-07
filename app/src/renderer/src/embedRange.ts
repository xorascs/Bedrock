// Pure character-range extraction and live CRDT slice synchronization for in-place editing of ![[Note]], ![[Note#Section]], and ![[Note#^block]].
import * as Y from 'yjs'
import { diffRange } from '../../../../shared/diff.ts'
import { findHeading, headings } from './links'
import { readFrontmatter } from './properties'

export type SectionRange = { from: number; to: number; text: string }

/**
 * Character range `[from, to)` inside `fullText` corresponding to an embed subpath (`""`, `"#Heading"`, `"#H1#H2"`, `"#^block"`).
 * Preserves YAML frontmatter for whole-note embeds and keeps inline/standalone `^block` IDs intact outside `[from, to)`.
 */
export function extractSectionRange(fullText: string, sub: string): SectionRange | null {
  const fmEnd = readFrontmatter(fullText)?.end ?? 0
  const body = fullText.slice(fmEnd)
  if (!sub) return { from: fmEnd, to: fullText.length, text: body }

  const clean = sub.replace(/^#/, '').trim()
  if (!clean) return { from: fmEnd, to: fullText.length, text: body }

  const lines = body.split('\n')
  const starts: number[] = []
  let pos = 0
  for (const l of lines) {
    starts.push(pos)
    pos += l.length + 1
  }

  if (clean.startsWith('^')) {
    const id = clean.slice(1).replace(/[^\w-]/g, '')
    if (!id) return null
    const i = lines.findIndex((l) => new RegExp(`\\s\\^${id}\\s*$`).test(l) || l.trim() === `^${id}`)
    if (i < 0) return null
    if (lines[i].trim() === `^${id}`) {
      let end = i
      while (end > 0 && !lines[end - 1].trim()) end--
      if (end === 0) return { from: fmEnd, to: fmEnd, text: '' }
      const kind = (l: string) => (/^\s*([-*+]|\d+[.)])\s|^\s+\S/.test(l) ? 'list' : l.startsWith('>') ? 'quote' : l.startsWith('|') ? 'table' : l.trim() ? 'text' : '')
      const k = kind(lines[end - 1] ?? '')
      let start = end
      while (start > 0 && kind(lines[start - 1]) === k) start--
      const from = fmEnd + starts[start]
      const to = fmEnd + starts[end - 1] + lines[end - 1].length
      return { from, to, text: fullText.slice(from, to) }
    }
    const suffix = /\s\^[\w-]+\s*$/.exec(lines[i])
    const from = fmEnd + starts[i]
    const to = from + (suffix ? suffix.index : lines[i].length)
    return { from, to, text: fullText.slice(from, to) }
  }

  const found = findHeading(headings(body), lines.length, sub)
  if (!found) return null
  const startLine = found.heading.line
  let endLine = found.end
  while (endLine > startLine + 1 && !lines[endLine - 1].trim()) endLine--
  const from = fmEnd + starts[startLine]
  const to = fmEnd + starts[endLine - 1] + lines[endLine - 1].length
  return { from, to, text: fullText.slice(from, to) }
}

/**
 * Tracks a live editable slice `[from, to)` of a shared `Y.Text` using `Y.RelativePosition` anchors,
 * so edits by colleagues outside the section shift offsets seamlessly and local edits apply minimal CRDT diffs.
 */
export class YTextSlice {
  readonly ytext: Y.Text
  private startRel: Y.RelativePosition
  private endRel: Y.RelativePosition

  constructor(ytext: Y.Text, range: { from: number; to: number }) {
    this.ytext = ytext
    // Pin start to the char immediately before the slice (assoc -1) and end to the char immediately after (assoc 0),
    // so replacing the first or last word inside the slice never detaches either boundary.
    this.startRel = Y.createRelativePositionFromTypeIndex(ytext, range.from, -1)
    this.endRel = Y.createRelativePositionFromTypeIndex(ytext, range.to, 0)
  }

  /** Current `[from, to)` offsets inside `ytext`, automatically adjusted for concurrent remote edits. */
  bounds(): { from: number; to: number } {
    const doc = this.ytext.doc!
    const len = this.ytext.length
    const s = Y.createAbsolutePositionFromRelativePosition(this.startRel, doc)?.index ?? 0
    const e = Y.createAbsolutePositionFromRelativePosition(this.endRel, doc)?.index ?? len
    const from = Math.max(0, Math.min(len, s))
    const to = Math.max(from, Math.min(len, e))
    return { from, to }
  }

  read(): string {
    const { from, to } = this.bounds()
    return this.ytext.toString().slice(from, to)
  }

  /** Applies the minimal character diff between the current slice and `next` straight to `ytext`. */
  write(next: string, origin?: unknown): boolean {
    const { from, to } = this.bounds()
    const current = this.ytext.toString().slice(from, to)
    if (current === next) return false
    const d = diffRange(current, next)
    this.ytext.doc!.transact(() => {
      if (d.to > d.from) this.ytext.delete(from + d.from, d.to - d.from)
      if (d.insert) this.ytext.insert(from + d.from, d.insert)
    }, origin)
    const nextTo = from + next.length
    this.startRel = Y.createRelativePositionFromTypeIndex(this.ytext, from, -1)
    this.endRel = Y.createRelativePositionFromTypeIndex(this.ytext, nextTo, 0)
    return true
  }
}
