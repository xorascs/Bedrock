import { display, type Env, evaluate, type FileInfo, toNumber, tx, type VarFn } from './expr.ts'

/*
 * ```calc``` block: a balance table from ranges, lists and formulas (the Bases formula language).
 *   level: 1..20                  list column (a..b, optionally "step s")
 *   rarity: ["Common", "Rare"]    list column
 *   k: 1.15                       constant, not shown
 *   k: 1.15 (1..2 step 0.05)      constant with a what-if slider (the app writes the value back on release)
 *   xp = level ^ 2 * k            computed column; sees constants, this row's columns, prev.<col>, row (1-based),
 *                                 col.<list column> (the whole list), acc(x) (running total of x, per call)
 *   sum: xp, total                footer with column sums
 *   chart: xp, total              line chart; "chart: bar a, b" grouped bars; "chart: stacked a, b" stacked bars
 *   name: Economy                 this block's name, for use: in other blocks
 *   use: econ = [[Note#Economy]]  econ.<constant> and econ.sum_<column> from another block ([[Note]]: its first calc)
 *   export: Assets/Data/xp.json   where "Export to Unity" writes (inside the vault's Unity project folder)
 * Shared by the app (Live Preview, Reading, PDF, web, Android) and the public site. Lines starting with # or // are comments.
 */

export type ChartKind = 'line' | 'bar' | 'stacked'
export type Slider = { name: string; value: number; min: number; max: number; step: number; line: string }
export type CalcOptions = {
  /** Slider values being dragged: computed, not written. */
  overrides?: Record<string, number>
  /** [[target]] → that note's text (published notes only on the site); without it use: reports an error. */
  resolve?: (target: string) => string | null
  /** Blocks on the use: chain so far ("note#block"), against cycles. */
  visited?: string[]
}
export type CalcResult = {
  name?: string
  columns: string[]
  rows: unknown[][]
  sums: (number | null)[] | null
  chart: string[]
  chartKind: ChartKind
  sliders: Slider[]
  /** [[targets]] this block reads through use: (the app re-renders when they change). */
  uses: string[]
  export?: string
  consts: Record<string, unknown>
  errors: string[]
}

const MAX_ROWS = 1000
const MAX_USE_DEPTH = 4
const LINE = /^([\p{L}_$][\p{L}\p{N}_$]*)\s*([=:])\s*(.+)$/u
const RANGE = /^(-?\d*\.?\d+)\s*\.\.\s*(-?\d*\.?\d+)(?:\s+(?:step|шаг)\s+(\d*\.?\d+))?$/i
const SLIDER = /^(.*?\S)\s*\(\s*(-?\d*\.?\d+)\s*\.\.\s*(-?\d*\.?\d+)(?:\s+(?:step|шаг)\s+(\d*\.?\d+))?\s*\)$/i
const USE = /^([\p{L}_$][\p{L}\p{N}_$]*)\s*=\s*\[\[([^\]#|]+?)(?:#([^\]|]+?))?(?:\|[^\]]*)?\]\]$/u
const RESERVED = new Set(['row', 'prev', 'col', 'acc'])

const NO_FILE: FileInfo = { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: {} }
const env = (vars: Record<string, unknown>): Env => ({ row: NO_FILE, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined, vars })

function range(a: number, b: number, step: number): number[] {
  const s = Math.abs(step) || 1
  const out: number[] = []
  for (let x = a; a <= b ? x <= b + 1e-9 : x >= b - 1e-9; x += a <= b ? s : -s) {
    out.push(Math.round(x * 1e9) / 1e9)
    if (out.length > MAX_ROWS) throw new Error(tx('Больше {0} строк', MAX_ROWS))
  }
  return out
}

/** A slider's default step: a power of ten giving about 100 stops over the range (1..2 → 0.01, 0..100 → 1). */
const niceStep = (min: number, max: number) => (max > min ? 10 ** Math.floor(Math.log10((max - min) / 100)) : 1)

/** Decimal places needed to format a slider's step without losing precision (0.25 → 2, 0.125 → 3, 1e-5 → 5). */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0
  const [mant, exp] = String(step).toLowerCase().split('e')
  const frac = mant.includes('.') ? mant.split('.')[1].length : 0
  return Math.max(0, frac - (exp ? Number(exp) : 0))
}

/** Fingerprint of the calc blocks imported through use:, so Live Preview redraws only when a referenced calc changes. */
export function calcUseKey(source: string, resolve?: (target: string) => string | null, seen = new Set<string>(), depth = 0): string {
  if (!resolve || depth >= MAX_USE_DEPTH || !/^\s*use\s*:/im.test(source)) return ''
  const out: string[] = []
  for (const m of source.matchAll(/^\s*use\s*:[^=\n]*=\s*\[\[([^\]#|]+)/gim)) {
    const t = m[1].trim()
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    const text = resolve(t)
    const blocks = text == null ? '' : calcBlocks(text).join('\n\0')
    out.push(`${k}\0${text == null ? '!' : blocks}`, blocks ? calcUseKey(blocks, resolve, seen, depth + 1) : '')
  }
  return out.join('\0')
}

/** The ```calc bodies in a note's text, in order. */
export function calcBlocks(text: string): string[] {
  const out: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})\s*calc\s*$/i.exec(lines[i])
    if (!open) continue
    const body: string[] = []
    for (i++; i < lines.length && !new RegExp(`^\\s*${open[2][0]}{${open[2].length},}\\s*$`).test(lines[i]); i++) body.push(lines[i])
    out.push(body.join('\n'))
  }
  return out
}

/** The block named `name` in a note (name: line), or its first block. */
export function findCalcBlock(text: string, name?: string): string | null {
  const blocks = calcBlocks(text)
  if (!name) return blocks[0] ?? null
  const want = name.trim().toLowerCase()
  return blocks.find((b) => b.split('\n').some((l) => /^\s*name\s*:/i.test(l) && l.split(':').slice(1).join(':').trim().toLowerCase() === want)) ?? null
}

export function computeCalc(source: string, opts: CalcOptions = {}): CalcResult {
  const errors: string[] = []
  const consts: Record<string, unknown> = {}
  const cols: { name: string; list?: unknown[]; formula?: string }[] = []
  const sliders: Slider[] = []
  const uses: string[] = []
  let sumOf: string[] | null = null
  let chart: string[] = []
  let chartKind: ChartKind = 'line'
  let name: string | undefined
  let exportPath: string | undefined

  source.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) return
    const m = LINE.exec(line)
    if (!m) return errors.push(tx('Строка {0}: ожидалось «имя = формула» или «имя: значение»', i + 1))
    const [, key, sep, value] = m
    const directive = sep === ':' ? key.toLowerCase() : ''
    if (directive === 'sum' || directive === 'итого') {
      sumOf = value.split(',').map((s) => s.trim()).filter(Boolean)
      return
    }
    if (directive === 'chart' || directive === 'график') {
      const kind = /^(bar|stacked|line)\s+/i.exec(value)
      if (kind) chartKind = kind[1].toLowerCase() as ChartKind
      chart = value.slice(kind?.[0].length ?? 0).split(',').map((s) => s.trim()).filter(Boolean)
      return
    }
    if (directive === 'name') {
      name = value.trim()
      return
    }
    if (directive === 'export') {
      exportPath = value.trim()
      return
    }
    if (directive === 'use') {
      const u = USE.exec(value.trim())
      if (!u) return errors.push(tx('Строка {0}: ожидалось «use: имя = [[Заметка#Блок]]»', i + 1))
      const [, alias, target, block] = u
      uses.push(target)
      try {
        consts[alias] = importBlock(target.trim(), block?.trim(), opts)
      } catch (e) {
        errors.push(`use ${alias}: ${(e as Error).message}`)
      }
      return
    }
    if (RESERVED.has(key)) return errors.push(tx('Строка {0}: имя «{1}» занято', i + 1, key))
    if (sep === '=') return cols.push({ name: key, formula: value })
    try {
      const s = SLIDER.exec(value)
      if (s && !RANGE.test(value)) {
        const min = Number(s[2]), max = Number(s[3])
        const base = toNumber(evaluate(s[1], env(consts)))
        if (!Number.isFinite(base)) throw new Error(tx('у слайдера должно быть число'))
        const v = opts.overrides && key in opts.overrides ? opts.overrides[key] : base
        sliders.push({ name: key, value: v, min: Math.min(min, max), max: Math.max(min, max), step: Number(s[4]) || niceStep(Math.min(min, max), Math.max(min, max)), line })
        consts[key] = v
        return
      }
      const r = RANGE.exec(value)
      const v = r ? range(Number(r[1]), Number(r[2]), Number(r[3] ?? 1)) : evaluate(value, env(consts))
      if (Array.isArray(v)) cols.push({ name: key, list: v })
      else consts[key] = opts.overrides && key in opts.overrides ? opts.overrides[key] : v
    } catch (e) {
      errors.push(tx('Строка {0}: {1}', i + 1, (e as Error).message))
    }
  })

  const count = Math.min(MAX_ROWS, Math.max(1, ...cols.map((c) => c.list?.length ?? 0)))
  const col = Object.fromEntries(cols.filter((c) => c.list).map((c) => [c.name, c.list]))
  // acc(x): one running total per column and call site (a formula may hold several acc() calls)
  const accs = cols.map(() => new Map<object, number>())
  const rows: unknown[][] = []
  let prev: Record<string, unknown> | null = null
  const failed = new Set<string>()
  for (let r = 0; r < count; r++) {
    const vals: Record<string, unknown> = { ...consts, row: r + 1, prev, col }
    for (const c of cols) if (c.list) vals[c.name] = c.list[r] ?? null
    cols.forEach((c, ci) => {
      if (!c.formula) return
      const acc: VarFn = (args, site) => {
        const total = (accs[ci].get(site) ?? 0) + (toNumber(args[0]) || 0)
        accs[ci].set(site, total)
        return total
      }
      try {
        vals[c.name] = evaluate(c.formula, env({ ...vals, acc }))
      } catch (e) {
        vals[c.name] = null
        if (!failed.has(c.name)) errors.push(`${c.name}: ${(e as Error).message}`)
        failed.add(c.name)
      }
    })
    rows.push(cols.map((c) => vals[c.name]))
    prev = Object.fromEntries(cols.map((c) => [c.name, vals[c.name]]))
  }

  const names = cols.map((c) => c.name)
  const sumList = sumOf as string[] | null
  const sums = sumList && sumList.every((s) => names.includes(s))
    ? names.map((n, ci) => (sumList.includes(n) ? rows.reduce((acc, row) => acc + (toNumber(row[ci]) || 0), 0) : null))
    : null
  if (sumList && !sums) errors.push(tx('sum: нет колонки {0}', sumList.filter((s) => !names.includes(s)).join(', ')))
  const missing = chart.filter((c) => !names.includes(c))
  if (missing.length) errors.push(tx('chart: нет колонки {0}', missing.join(', ')))
  return { name, columns: names, rows, sums, chart: chart.filter((c) => names.includes(c)), chartKind, sliders, uses, export: exportPath, consts, errors }
}

/** Another block's constants and column sums (sum_<column>) for use:. */
function importBlock(target: string, block: string | undefined, opts: CalcOptions): Record<string, unknown> {
  if (!opts.resolve) throw new Error(tx('ссылки на другие блоки здесь не работают'))
  const key = `${target.toLowerCase()}#${(block ?? '').toLowerCase()}`
  const visited = opts.visited ?? []
  if (visited.includes(key)) throw new Error(tx('цикл: {0}', [...visited, key].join(' → ')))
  if (visited.length >= MAX_USE_DEPTH) throw new Error(tx('слишком длинная цепочка use: (больше {0})', MAX_USE_DEPTH))
  const text = opts.resolve(target)
  if (text == null) throw new Error(tx('заметка «{0}» не найдена', target))
  const body = findCalcBlock(text, block)
  if (body == null) throw new Error(block ? tx('в «{0}» нет блока calc «{1}»', target, block) : tx('в «{0}» нет блока calc', target))
  const r = computeCalc(body, { resolve: opts.resolve, visited: [...visited, key] }) // the other block's own slider values, not ours
  const nested = r.errors.find((e) => e.startsWith('use '))
  if (nested) throw new Error(nested)
  const out: Record<string, unknown> = { ...r.consts }
  r.columns.forEach((c, ci) => (out[`sum_${c}`] = r.rows.reduce((acc, row) => acc + (toNumber(row[ci]) || 0), 0)))
  return out
}

/** The slider line with its value replaced (the range and step stay as written). */
export function patchSliderLine(line: string, value: number): string {
  return line.replace(/^(\s*[\p{L}_$][\p{L}\p{N}_$]*\s*:\s*)(.*?\S)(\s*\(.*\)\s*)$/u, (_, head: string, _old: string, tail: string) => head + String(value) + tail)
}

/** RFC 4180 CSV: header + rows, numbers as plain JS numbers (dot decimal) so Unity's parsers read them. */
export function toCsv({ columns, rows }: Pick<CalcResult, 'columns' | 'rows'>): string {
  const field = (v: unknown) => {
    const t = typeof v === 'number' ? String(v) : display(v)
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  return [columns, ...rows].map((r) => r.map(field).join(',')).join('\r\n') + '\r\n'
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)
const fmt = (v: number) => display(Math.round(v * 100) / 100)

/** A small SVG chart: lines over rows, or grouped / stacked bars per row (x labels from the first column). */
export function chartSvg(r: CalcResult): string {
  const series = r.chart.map((name) => ({ name, ys: r.rows.map((row) => toNumber(row[r.columns.indexOf(name)])) }))
  const finite = (v: number) => (Number.isFinite(v) ? v : 0)
  const n = r.rows.length
  if (!series.length || !n || (r.chartKind === 'line' && n < 2)) return ''
  let lo = 0, hi = 0
  if (r.chartKind === 'stacked') {
    for (let j = 0; j < n; j++) {
      let pos = 0, neg = 0
      for (const s of series) (s.ys[j] >= 0 ? (pos += finite(s.ys[j])) : (neg += finite(s.ys[j])))
      hi = Math.max(hi, pos)
      lo = Math.min(lo, neg)
    }
  } else {
    const all = series.flatMap((s) => s.ys).filter(Number.isFinite)
    if (!all.length) return ''
    hi = Math.max(0, ...all)
    lo = Math.min(0, ...all)
  }
  if (hi === lo) hi = lo + 1
  const W = 600, H = 220, L = 52, B = 22, T = 22, R = 10
  const y = (v: number) => T + (H - T - B) * (1 - (v - lo) / (hi - lo))
  const text = (attrs: string, t: string) => `<text ${attrs}>${esc(t)}</text>`
  let body = `<line x1="${L}" y1="${y(0)}" x2="${W - R}" y2="${y(0)}" class="calc-axis"/><line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" class="calc-axis"/>`
    + text(`x="${L - 6}" y="${y(hi) + 4}" text-anchor="end"`, fmt(hi))
    + (lo < 0 ? text(`x="${L - 6}" y="${y(lo) + 4}" text-anchor="end"`, fmt(lo)) : '')
    + text(`x="${L - 6}" y="${y(0) + 4}" text-anchor="end"`, '0')
  if (r.chartKind === 'line') {
    const x = (i: number) => L + (i * (W - L - R)) / (n - 1)
    body += text(`x="${L}" y="${H - 6}" text-anchor="middle"`, display(r.rows[0][0])) + text(`x="${W - R}" y="${H - 6}" text-anchor="end"`, display(r.rows.at(-1)![0]))
    body += series.map((s, i) => `<polyline points="${s.ys.map((v, j) => (Number.isFinite(v) ? `${x(j)},${y(v)}` : '')).filter(Boolean).join(' ')}" class="calc-line calc-line-${i % 4}"/>`).join('')
  } else {
    const slot = (W - L - R) / n
    const group = slot * 0.8
    const every = Math.ceil(n / 12) // thin the x labels past 12 rows
    for (let j = 0; j < n; j++) {
      const x0 = L + j * slot + (slot - group) / 2
      if (j % every === 0) body += text(`x="${x0 + group / 2}" y="${H - 6}" text-anchor="middle"`, display(r.rows[j][0]))
      let pos = 0, neg = 0
      series.forEach((s, i) => {
        const v = finite(s.ys[j])
        let from: number, to: number, bx: number, bw: number
        if (r.chartKind === 'stacked') {
          ;[from, to] = v >= 0 ? [pos, (pos += v)] : [neg, (neg += v)]
          bx = x0
          bw = group
        } else {
          ;[from, to] = [0, v]
          bw = group / series.length
          bx = x0 + i * bw
        }
        const top = Math.min(y(from), y(to))
        body += `<rect x="${bx}" y="${top}" width="${Math.max(1, bw - 1)}" height="${Math.abs(y(from) - y(to))}" class="calc-bar calc-bar-${i % 4}"><title>${esc(`${s.name}: ${fmt(v)}`)}</title></rect>`
      })
    }
  }
  body += series.map((s, i) => text(`x="${L + 8 + i * 110}" y="${T - 8}" class="calc-legend calc-line-${i % 4}"`, `— ${s.name}`)).join('')
  return `<svg viewBox="0 0 ${W} ${H}" class="calc-chart" role="img">${body}</svg>`
}

/** Table, chart and errors as HTML (every value escaped), inside .calc-output so sliders can redraw just this part. */
export function calcHtml(r: CalcResult): string {
  const cell = (tag: 'th' | 'td', v: unknown) => `<${tag}${typeof v === 'number' ? ' class="calc-num"' : ''}>${esc(display(v))}</${tag}>`
  let html = ''
  if (r.columns.length) {
    html += '<table><thead><tr>' + r.columns.map((c) => cell('th', c)).join('') + '</tr></thead><tbody>'
    html += r.rows.map((row) => '<tr>' + row.map((v) => cell('td', v)).join('') + '</tr>').join('') + '</tbody>'
    if (r.sums) html += '<tfoot><tr>' + r.sums.map((s, i) => (s == null && i === 0 ? cell('td', 'Σ') : cell('td', s))).join('') + '</tr></tfoot>'
    html += '</table>' + chartSvg(r)
  }
  return `<div class="calc-output">${html}${r.errors.map((e) => `<div class="calc-error">${esc(e)}</div>`).join('')}</div>`
}

