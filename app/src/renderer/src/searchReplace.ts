// Pure vault-wide search & replace engine: literal & regex capture replacement, non-overlapping spans, inline diff previews.
import type { ReplacePattern } from './search'

export type ReplaceMatch = {
  from: number
  to: number
  line: number
  before: string
  after: string
}

export type ReplacePlan = {
  matches: ReplaceMatch[]
  nextText: string
}

export type DiffSegment = { kind: 'same' | 'del' | 'ins'; text: string }

const MAX_MATCHES_PER_FILE = 5000

/** Computes line start offsets for 0-based line lookup in O(log N). */
function lineStarts(text: string): number[] {
  const out = [0]
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) out.push(i + 1)
  }
  return out
}

function lineOf(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Expands regex capture references ($1, $&, $$) when `isRegex` is true; otherwise returns literal `replacement`. */
function computeReplacement(matched: string, pat: ReplacePattern, replacement: string): string {
  if (!pat.isRegex) return replacement
  const single = new RegExp(pat.re.source, pat.re.flags.replace('g', ''))
  return matched.replace(single, replacement)
}

/** Finds all non-overlapping replacement spans across `text` and computes the resulting text. */
export function planReplaceInText(text: string, patterns: ReplacePattern[], replacement: string): ReplacePlan {
  if (!patterns.length || !text) return { matches: [], nextText: text }
  const raw: { from: number; to: number; before: string; after: string }[] = []
  for (const pat of patterns) {
    const re = new RegExp(pat.re.source, pat.re.flags.includes('g') ? pat.re.flags : `${pat.re.flags}g`)
    let m: RegExpExecArray | null
    let guard = 0
    while ((m = re.exec(text)) && guard < MAX_MATCHES_PER_FILE) {
      guard++
      const hit = m[0]
      if (!hit.length) {
        re.lastIndex = m.index + 1
        continue
      }
      raw.push({
        from: m.index,
        to: m.index + hit.length,
        before: hit,
        after: computeReplacement(hit, pat, replacement),
      })
    }
  }
  if (!raw.length) return { matches: [], nextText: text }

  // Keep earliest, longest non-overlapping spans.
  raw.sort((a, b) => a.from - b.from || b.to - a.to)
  const starts = lineStarts(text)
  const matches: ReplaceMatch[] = []
  let lastEnd = 0
  let out = ''
  for (const span of raw) {
    if (span.from < lastEnd) continue
    matches.push({ ...span, line: lineOf(starts, span.from) })
    out += text.slice(lastEnd, span.from) + span.after
    lastEnd = span.to
  }
  out += text.slice(lastEnd)
  return { matches, nextText: out }
}

/** Replaces a single match range `[from, to)` inside `text`. */
export function applyReplaceOne(text: string, match: Pick<ReplaceMatch, 'from' | 'to' | 'after'>): string {
  return text.slice(0, match.from) + match.after + text.slice(match.to)
}

/** Replaces all matches belonging to a specific 0-based `line` inside `text`. */
export function applyReplaceLine(text: string, matches: ReplaceMatch[], line: number): string {
  const onLine = matches.filter((m) => m.line === line)
  if (!onLine.length) return text
  let pos = 0
  let out = ''
  for (const m of onLine) {
    out += text.slice(pos, m.from) + m.after
    pos = m.to
  }
  return out + text.slice(pos)
}

/** Builds inline diff segments (`same` / `del` / `ins`) for a single 0-based line preview. */
export function diffLineSegments(text: string, line: number, matches: ReplaceMatch[]): DiffSegment[] {
  const starts = lineStarts(text)
  const lineStart = starts[line] ?? 0
  const lineEnd = line + 1 < starts.length ? starts[line + 1] - 1 : text.length
  const lineText = text.slice(lineStart, lineEnd)
  const onLine = matches.filter((m) => m.from < lineEnd && m.to > lineStart)
  if (!onLine.length) return [{ kind: 'same', text: lineText }]

  const segs: DiffSegment[] = []
  let pos = lineStart
  for (const m of onLine) {
    const a = Math.max(lineStart, m.from)
    const b = Math.min(lineEnd, m.to)
    if (a > pos) segs.push({ kind: 'same', text: text.slice(pos, a) })
    if (b > a) segs.push({ kind: 'del', text: text.slice(a, b) })
    if (m.from >= lineStart && m.after) segs.push({ kind: 'ins', text: m.after })
    pos = Math.max(pos, b)
  }
  if (pos < lineEnd) segs.push({ kind: 'same', text: text.slice(pos, lineEnd) })
  return segs
}
