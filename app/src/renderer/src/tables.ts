// Markdown (GFM) tables as data: parse, edit (rows, columns, sort, alignment) and write back.

export type Align = 'left' | 'center' | 'right' | null
/** rows[0] is the header. Cells keep their Markdown (escaped \| included). */
export type Table = { rows: string[][]; align: Align[] }

/** Cells of one table line; a backslash-escaped pipe stays inside its cell. */
export function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cell += '\\|'
      i++
    } else if (s[i] === '|') {
      cells.push(cell.trim())
      cell = ''
    } else cell += s[i]
  }
  cells.push(cell.trim())
  return cells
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

/** Updates one cell (escapes unescaped `|` and collapses newlines to `<br>`). */
export function setCell(t: Table, row: number, col: number, value: string): Table {
  const clean = value.replace(/\r?\n/g, '<br>').replace(/(?<!\\)\|/g, '\\|').trim()
  return { ...t, rows: t.rows.map((r, i) => (i === row ? r.map((v, j) => (j === col ? clean : v)) : r)) }
}

/** The skeleton "Insert table" puts in: 3 columns, a header and two rows. */
export const NEW_TABLE = formatTable({ rows: [['', '', ''], ['', '', ''], ['', '', '']], align: [null, null, null] })
