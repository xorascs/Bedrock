// Markdown (GFM) tables as data: parse, edit (rows, columns, sort, alignment) and write back.
import { findInlineMath } from './math'

export type Align = 'left' | 'center' | 'right' | null
/** rows[0] is the header. Cells keep their Markdown (escaped \| included). */
export type Table = { rows: string[][]; align: Align[] }

/** End index (exclusive) of a CommonMark backtick code span starting at `start`, or -1 if unclosed. */
function codeSpanEnd(s: string, start: number): number {
  let ticks = 0
  while (s[start + ticks] === '`') ticks++
  for (let i = start + ticks; i < s.length; ) {
    if (s[i] !== '`') {
      i++
      continue
    }
    let run = 0
    while (s[i + run] === '`') run++
    if (run === ticks) return i + run
    i += run
  }
  return -1
}

/**
 * Walks one table line, calling `onPipe` only for unescaped `|` outside `` `code` `` and `$math$` spans.
 * Passes each non-delimiter slice (including intact code/math spans and backslash pairs) to `onText`.
 */
function scanTableLine(s: string, onText: (chunk: string) => void, onPipe: (index: number) => void) {
  let start = 0
  const flush = (end: number) => {
    if (end > start) onText(s.slice(start, end))
    start = end
  }
  for (let i = 0; i < s.length; ) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length) {
      i += 2
      continue
    }
    if (ch === '`') {
      const end = codeSpanEnd(s, i)
      if (end > 0) {
        i = end
        continue
      }
      while (s[i] === '`') i++
      continue
    }
    if (ch === '$') {
      const m = findInlineMath(s, i)
      if (m) {
        i = m.to
        continue
      }
    }
    if (ch === '|') {
      flush(i)
      onPipe(i)
      start = i + 1
    }
    i++
  }
  flush(s.length)
}

/** Cells of one table line; `\|` and pipes inside `` `inline code` `` or `$LaTeX$` stay inside their cell. */
export function splitRow(line: string): string[] {
  const s = line.trim()
  const cells: string[] = []
  let cell = ''
  let startedWithPipe = false
  let lastPipe = -1
  scanTableLine(
    s,
    (chunk) => (cell += chunk),
    (idx) => {
      if (idx === 0) startedWithPipe = true
      lastPipe = idx
      cells.push(cell.trim())
      cell = ''
    },
  )
  cells.push(cell.trim())
  if (cells.length > 1 && startedWithPipe) cells.shift()
  if (cells.length > 1 && lastPipe === s.length - 1) cells.pop()
  return cells
}

/** Unescapes `\|` inside a parsed table cell for Markdown rendering (keeps `\\|` as `\|`). */
export const unescapeTableCell = (cell: string) => cell.replace(/\\\|/g, '|')

/** Recognised task statuses inside table cells (avoids turning `[1]` or `[A]` into checkboxes). */
export const TABLE_TASK_RE = /^([ \t]*)\[([ xX\-/?!>])\](?: |$)/

/**
 * Character offset (in `line`) and status char of the `taskIndex`-th `[ ]`/`[x]` checkbox inside cell `col` of a
 * Markdown table row (supports multiple checkboxes separated by `<br>` and leading list indentation).
 */
export function findTableTaskOffset(line: string, col: number, taskIndex = 0): { offset: number; status: string } | null {
  const lead = /^\s*/.exec(line)![0].length
  const s = line.trim()
  const pipes: number[] = []
  scanTableLine(s, () => {}, (idx) => pipes.push(idx))
  const spans: [number, number][] = []
  let prev = 0
  for (const p of pipes) {
    spans.push([prev, p])
    prev = p + 1
  }
  spans.push([prev, s.length])
  if (spans.length > 1 && pipes[0] === 0) spans.shift()
  if (spans.length > 1 && pipes.at(-1) === s.length - 1) spans.pop()
  const span = spans[col]
  if (!span) return null
  const cell = s.slice(span[0], span[1])
  let seen = 0
  let segStart = 0
  const br = /<br\s*\/?>/gi
  for (;;) {
    const nextBr = br.exec(cell)
    const segEnd = nextBr ? nextBr.index : cell.length
    const seg = cell.slice(segStart, segEnd)
    const m = TABLE_TASK_RE.exec(seg)
    if (m) {
      if (seen === taskIndex) return { offset: lead + span[0] + segStart + m[1].length + 1, status: m[2] }
      seen++
    }
    if (!nextBr) break
    segStart = nextBr.index + nextBr[0].length
  }
  return null
}

const DELIMITER = /^\s*:?-+:?\s*$/

export function parseTable(text: string): Table | null {
  const lines = text.split('\n').filter((l) => l.trim())
  if (lines.length < 2 || !lines.every((l) => l.includes('|'))) return null
  const delim = splitRow(lines[1])
  if (!delim.every((c) => DELIMITER.test(c))) return null
  const align = delim.map((c): Align => {
    const l = c.trim().startsWith(':')
    const r = c.trim().endsWith(':')
    return l && r ? 'center' : r ? 'right' : l ? 'left' : null
  })
  const rows = [lines[0], ...lines.slice(2)].map(splitRow)
  const width = Math.max(align.length, ...rows.map((r) => r.length))
  return normalize({ rows, align }, width)
}

function normalize(t: Table, width: number): Table {
  return {
    rows: t.rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')),
    align: Array.from({ length: width }, (_, i) => t.align[i] ?? null),
  }
}

/** Markdown with columns padded to the same width, as Obsidian writes it. */
export function formatTable(t: Table): string {
  const widths = t.align.map((_, c) => Math.max(3, ...t.rows.map((r) => r[c].length)))
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const delim = widths.map((w, c) => {
    const a = t.align[c]
    return a === 'center' ? `:${'-'.repeat(w - 2)}:` : a === 'right' ? `${'-'.repeat(w - 1)}:` : a === 'left' ? `:${'-'.repeat(w - 1)}` : '-'.repeat(w)
  })
  const [head, ...body] = t.rows.map((r) => line(r.map((cell, c) => cell.padEnd(widths[c]))))
  return [head, line(delim), ...body].join('\n')
}

const blank = (t: Table) => t.align.map(() => '')

/** A new empty row at index `at` (1 = first body row; the header stays first). */
export function insertRow(t: Table, at: number): Table {
  const rows = [...t.rows]
  rows.splice(Math.max(1, Math.min(at, rows.length)), 0, blank(t))
  return { ...t, rows }
}

export function deleteRow(t: Table, i: number): Table {
  if (i < 1) return t // the header can't go
  return { ...t, rows: t.rows.filter((_, j) => j !== i) }
}

export function insertColumn(t: Table, at: number): Table {
  const put = <T>(list: T[], v: T) => [...list.slice(0, at), v, ...list.slice(at)]
  return { rows: t.rows.map((r) => put(r, '')), align: put(t.align, null) }
}

export function deleteColumn(t: Table, c: number): Table {
  if (t.align.length <= 1) return t
  return { rows: t.rows.map((r) => r.filter((_, j) => j !== c)), align: t.align.filter((_, j) => j !== c) }
}

/** Moves body row `i` up (-1) or down (+1); the header stays. */
export function moveRow(t: Table, i: number, dir: -1 | 1): Table {
  const j = i + dir
  if (i < 1 || j < 1 || j >= t.rows.length) return t
  const rows = [...t.rows]
  ;[rows[i], rows[j]] = [rows[j], rows[i]]
  return { ...t, rows }
}

export function moveColumn(t: Table, c: number, dir: -1 | 1): Table {
  const d = c + dir
  if (d < 0 || d >= t.align.length) return t
  const swap = <T>(list: T[]) => {
    const out = [...list]
    ;[out[c], out[d]] = [out[d], out[c]]
    return out
  }
  return { rows: t.rows.map(swap), align: swap(t.align) }
}

/** Body rows sorted by column `c` (numbers by value, text alphabetically). */
export function sortRows(t: Table, c: number, dir: 'asc' | 'desc'): Table {
  const [head, ...body] = t.rows
  const sign = dir === 'asc' ? 1 : -1
  body.sort((a, b) => sign * a[c].localeCompare(b[c], undefined, { numeric: true, sensitivity: 'base' }))
  return { ...t, rows: [head, ...body] }
}

export function alignColumn(t: Table, c: number, align: Align): Table {
  return { ...t, align: t.align.map((a, j) => (j === c ? align : a)) }
}

/** Updates one cell (escapes unescaped `|` outside code/math spans and collapses newlines to `<br>`). */
export function setCell(t: Table, row: number, col: number, value: string): Table {
  const flat = value.replace(/\r?\n/g, '<br>').trim()
  let clean = ''
  scanTableLine(flat, (chunk) => (clean += chunk), () => (clean += '\\|'))
  return { ...t, rows: t.rows.map((r, i) => (i === row ? r.map((v, j) => (j === col ? clean : v)) : r)) }
}

/** The skeleton "Insert table" puts in: 3 columns, a header and two rows. */
export const NEW_TABLE = formatTable({ rows: [['', '', ''], ['', '', ''], ['', '', '']], align: [null, null, null] })
