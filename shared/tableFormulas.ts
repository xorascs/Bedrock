// Spreadsheet-style formulas in ordinary Markdown tables: a cell "=B2 * 1.15" shows its result.
// Columns are letters A, B, …; row 1 is the header row, so the first data row is row 2 (as in a spreadsheet).
// Ranges: sum(B2:B5), avg(B2:B5). The formula language is the Bases one (shared/expr.ts). Only the view changes:
// the note keeps the formula text. Shared by the app and the public site.
import { display, type Env, evaluate, type FileInfo } from './expr.ts'

const NO_FILE: FileInfo = { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: {} }
const REF = /\b([A-Z]{1,2})(\d+)(?::([A-Z]{1,2})(\d+))?\b/g
const col = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
const letters = (c: number): string => (c < 26 ? String.fromCharCode(65 + c) : letters(Math.floor(c / 26) - 1) + String.fromCharCode(65 + (c % 26)))
const NUMBER = /^-?\d+(?:[.,]\d+)?$/

/** Shown text for every cell: formulas evaluated, others unchanged. Errors show as #ERR, loops as #CYCLE. */
export function evalTable(grid: string[][]): string[][] {
  const cache = new Map<string, unknown>()
  const busy = new Set<string>()
  const value = (r: number, c: number): unknown => {
    const key = `${r}:${c}`
    if (cache.has(key)) return cache.get(key)
    const raw = (grid[r]?.[c] ?? '').trim()
    if (!raw.startsWith('=')) return NUMBER.test(raw) ? Number(raw.replace(',', '.')) : raw || null
    if (busy.has(key)) throw new Error('#CYCLE')
    busy.add(key)
    try {
      const vars: Record<string, unknown> = {}
      // Strings are left alone; only refs outside quotes become variables.
      const src = raw.slice(1).replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b([A-Z]{1,2}\d+(?::[A-Z]{1,2}\d+)?)\b/g, (m, str: string | undefined) => {
        if (str) return m
        REF.lastIndex = 0
        const [, c1, r1, c2, r2] = REF.exec(m)!
        const cell = (rr: number, cc: number) => {
          const name = `$${letters(cc)}${rr + 1}`
          vars[name] = value(rr, cc)
          return name
        }
        if (!c2) return cell(Number(r1) - 1, col(c1))
        const names: string[] = []
        for (let rr = Math.min(+r1, +r2) - 1; rr <= Math.max(+r1, +r2) - 1; rr++)
          for (let cc = Math.min(col(c1), col(c2)); cc <= Math.max(col(c1), col(c2)); cc++) names.push(cell(rr, cc))
        return `[${names.join(', ')}]`
      })
      const env: Env = { row: NO_FILE, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined, vars }
      const v = evaluate(src, env)
      cache.set(key, v)
      return v
    } finally {
      busy.delete(key)
    }
  }
  return grid.map((row, r) =>
    row.map((text, c) => {
      if (!text.trim().startsWith('=')) return text
      try {
        const v = value(r, c)
        return v == null ? '#ERR' : display(v)
      } catch (e) {
        return (e as Error).message === '#CYCLE' ? '#CYCLE' : '#ERR'
      }
    }),
  )
}
