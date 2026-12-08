// A .base file (YAML): filters, formulas, property names, summaries and views, evaluated over the vault's files.
import { parse as parseYaml } from 'yaml'
import { compare, DateValue, display, type Env, evaluate, type FileInfo, isEmpty, toNumber, truthy } from './expr.ts'
import { tx } from '../i18n.ts'

export type Filter = string | { and?: Filter[]; or?: Filter[]; not?: Filter[] }
export type ViewType = 'table' | 'cards' | 'list' | 'kanban' | 'calendar' | 'map'
export type BaseView = {
  type: ViewType
  name: string
  limit?: number
  filters?: Filter
  /** Columns shown, in order: file.name, note.status (or status), formula.x. */
  order?: string[]
  sort?: { property: string; direction?: 'ASC' | 'DESC' }[]
  groupBy?: { property: string; direction?: 'ASC' | 'DESC' }
  /** Kanban: secondary horizontal grouping property (swimlanes). */
  swimlaneBy?: string
  /** Calendar: date/datetime property (or file.ctime / file.mtime) placing notes on days. */
  dateProperty?: string
  /** Optional vault template path applied when creating a new note from this view. */
  template?: string
  /** column -> summary name (Average, Sum…) or a custom one from the base's `summaries`. */
  summaries?: Record<string, string>
  /** Cards: property holding the cover image. */
  image?: string
  /** Groups (kanban columns) by their shown key: manual order first, then the rest as sorted. */
  groupOrder?: string[]
  /** Groups (kanban columns) not shown. */
  hiddenGroups?: string[]
  /** Kanban: column key -> card paths in the order people put them. */
  cardOrder?: Record<string, string[]>
  /** Map: property or formula holding [lat, lng] or "lat, lng". */
  coordinates?: string
  /** Map: property or formula with a marker's Lucide icon name / CSS color. */
  markerIcon?: string
  markerColor?: string
  /** Map: tile URL template, or "dark" for a dark map. */
  mapTiles?: string
  /** Kanban: columns folded to a narrow strip. */
  collapsedGroups?: string[]
}
export type BaseConfig = {
  /** 'github': virtual read-only rows from the cached Unity GitHub tree (zero rows stored in Bedrock DB). */
  source?: 'vault' | 'github'
  filters?: Filter
  formulas?: Record<string, string>
  /** Per property: a column title, and the values a cell offers (options: a dropdown; Obsidian ignores the key). */
  properties?: Record<string, { displayName?: string; options?: string[] }>
  summaries?: Record<string, string>
  views: BaseView[]
}

export function parseBase(text: string): { config: BaseConfig; error?: string } {
  try {
    const raw = (parseYaml(text) ?? {}) as Partial<BaseConfig>
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(tx('ожидался словарь'))
    const views = (Array.isArray(raw.views) ? raw.views : []).filter((v) => v && typeof v === 'object').map((v, i) => ({ ...v, type: VIEW_TYPES.includes(v.type) ? v.type : 'table', name: String(v.name ?? tx("Вид {0}", i + 1)) }))
    return { config: { ...raw, views: views.length ? views : [{ type: 'table', name: tx('Таблица') }] } }
  } catch (e) {
    return { config: { views: [{ type: 'table', name: tx('Таблица') }] }, error: tx("Ошибка в YAML: {0}", (e as Error).message) }
  }
}
const VIEW_TYPES: ViewType[] = ['table', 'cards', 'list', 'kanban', 'calendar', 'map']

/** A group's key as stored in groupOrder / hiddenGroups / cardOrder. */
export const groupId = (key: unknown) => display(key)

/** Manually ordered groups first (in that order), then the others as they were; `withEmpty` adds listed groups that have no rows (kanban columns). */
export function orderGroups<G extends { key: unknown; rows: unknown[] }>(groups: G[], order: string[] | undefined, withEmpty: boolean, empty: (key: string) => G): G[] {
  if (!order?.length) return groups
  const byId = new Map(groups.map((g) => [groupId(g.key), g]))
  const listed = order.map((k) => byId.get(k) ?? (withEmpty ? empty(k) : undefined)).filter((g): g is G => !!g)
  return [...listed, ...groups.filter((g) => !order.includes(groupId(g.key)))]
}

/** Rows in a saved order (by path); rows not in it keep their order after the listed ones. */
export function orderRows<R extends { file: { path: string } }>(rows: R[], order: string[] | undefined): R[] {
  if (!order?.length) return rows
  const at = new Map(order.map((p, i) => [p, i]))
  return rows.map((r, i) => ({ r, i, k: at.get(r.file.path) ?? order.length + i })).sort((a, b) => a.k - b.k).map((x) => x.r)
}

/** A column's card order after dropping `path` before position `index` of `shown` (the column's cards as displayed). */
export function placeCard(shown: string[], path: string, index: number): string[] {
  const from = shown.indexOf(path)
  const rest = shown.filter((p) => p !== path)
  const at = from >= 0 && from < index ? index - 1 : index
  rest.splice(Math.max(0, Math.min(at, rest.length)), 0, path)
  return rest
}

/** [lat, lng], "lat, lng" or "[lat, lng]" -> numbers within range, else null. */
export function parseCoords(v: unknown): [number, number] | null {
  let pair: unknown[] | null = Array.isArray(v) ? v : null
  if (typeof v === 'string') pair = v.replace(/^\s*\[|\]\s*$/g, '').split(',')
  if (!pair || pair.length !== 2) return null
  const [lat, lng] = pair.map((x) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : Number.NaN))
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null
}

/** "status" -> "note.status"; file.* and formula.* stay. */
export const normalize = (p: string) => (/^(file|note|formula)\./.test(p) ? p : `note.${p}`)

/** properties.<k>.options as text values (YAML may give numbers), or null when the property has none. */
export function propertyOptions(config: BaseConfig, column: string): string[] | null {
  const o = (config.properties?.[column] ?? config.properties?.[column.replace(/^note\./, '')])?.options
  return Array.isArray(o) && o.length ? [...new Set(o.filter((x) => x != null && x !== '').map(String))] : null
}

/** A typed record name as a file name: no path or link characters, no leading dots, at most 120 characters. */
export const safeNoteName = (name: string) => name.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120).trim()

export function columnLabel(config: BaseConfig, column: string): string {
  const named = config.properties?.[column] ?? config.properties?.[column.replace(/^note\./, '')]
  if (named?.displayName) return named.displayName
  const [scope, ...rest] = column.split('.')
  const name = rest.join('.')
  if (scope === 'file') return FILE_LABELS[name] ?? `file.${name}`
  return name
}
const FILE_LABELS: Record<string, string> = { name: tx('Имя файла'), basename: tx('Имя'), path: tx('Путь'), folder: tx('Папка'), ext: tx('Расширение'), size: tx('Размер'), ctime: tx('Создан'), mtime: tx('Изменён'), tags: tx('Теги'), links: tx('Ссылки'), backlinks: tx('Обратные ссылки'), embeds: tx('Встраивания') }

export type Ctx = {
  files: FileInfo[]
  self?: FileInfo
  resolve: (target: string) => string | null
  /** Optional custom backlinks resolver (used by virtual `source: github` bases to link GDD notes -> repo files). */
  backlinks?: (path: string) => string[]
}

export type Row = { file: FileInfo; values: Record<string, unknown> }
export type Result = {
  columns: string[]
  groups: { key: unknown; rows: Row[]; summaries?: Record<string, unknown> }[]
  summaries: Record<string, unknown>
  total: number
  errors: string[]
}

/** Evaluates one view: filters (base and view), sort, group, limit, the shown columns and their summaries. */
export function runView(config: BaseConfig, view: BaseView, ctx: Ctx): Result {
  const errors = new Set<string>()
  const byPath = new Map(ctx.files.map((f) => [f.path, f]))
  let backIndex: Map<string, string[]> | undefined
  const backlinks = (path: string) => {
    if (ctx.backlinks) return ctx.backlinks(path)
    if (!backIndex) {
      backIndex = new Map()
      for (const f of ctx.files) for (const l of new Set(f.links)) backIndex.set(l, [...(backIndex.get(l) ?? []), f.path])
    }
    return backIndex.get(path) ?? []
  }

  const envFor = (row: FileInfo): Env => {
    const formulas = new Map<string, unknown>()
    const computing = new Set<string>()
    const env: Env = {
      row,
      self: ctx.self,
      resolve: ctx.resolve,
      backlinks,
      file: (p) => byPath.get(p),
      formula: (name) => {
        if (formulas.has(name)) return formulas.get(name)
        const src = config.formulas?.[name]
        if (src == null || computing.has(name)) return null // unknown, or refers to itself
        computing.add(name)
        const v = safe(() => evaluate(String(src), env), `formula.${name}`)
        computing.delete(name)
        formulas.set(name, v)
        return v
      },
    }
    return env
  }
  const safe = (f: () => unknown, where: string): unknown => {
    try {
      return f()
    } catch (e) {
      errors.add(`${where}: ${(e as Error).message}`)
      return null
    }
  }
  const passes = (filter: Filter | undefined, env: Env): boolean => {
    if (filter == null) return true
    if (typeof filter === 'string') return truthy(safe(() => evaluate(filter, env), filter))
    if (typeof filter !== 'object') return true
    if (filter.and && !filter.and.every((f) => passes(f, env))) return false
    if (filter.or && !filter.or.some((f) => passes(f, env))) return false
    if (filter.not && filter.not.some((f) => passes(f, env))) return false
    return true
  }
  const valueOf = (column: string, env: Env) => safe(() => evaluate(normalize(column), env), column)

  const rows = ctx.files
    .map((file) => ({ file, env: envFor(file) }))
    .filter(({ env }) => passes(config.filters, env) && passes(view.filters, env))

  const sorts = (view.sort ?? []).filter((s) => s?.property)
  rows.sort((a, b) => {
    for (const s of sorts) {
      const c = compare(valueOf(s.property, a.env), valueOf(s.property, b.env))
      if (c) return s.direction === 'DESC' ? -c : c
    }
    return sorts.length ? 0 : a.file.path.localeCompare(b.file.path, 'ru', { numeric: true })
  })
  const limited = view.limit && view.limit > 0 ? rows.slice(0, view.limit) : rows

  const columns = (view.order?.length ? view.order : ['file.name']).map(normalize)
  const extra = [view.image, view.coordinates, view.markerIcon, view.markerColor, view.dateProperty, view.swimlaneBy].filter((x): x is string => !!x).map(normalize)
  const evalCols = [...new Set([...columns, ...extra])]
  const toRow = ({ file, env }: (typeof rows)[number]): Row => ({ file, values: Object.fromEntries(evalCols.map((c) => [c, valueOf(c, env)])) })

  let groups: Result['groups']
  if (view.groupBy?.property) {
    const g = view.groupBy
    const map = new Map<string, { key: unknown; rows: Row[] }>()
    for (const r of limited) {
      const k = valueOf(g.property, r.env)
      const id = display(k)
      if (!map.has(id)) map.set(id, { key: k, rows: [] })
      map.get(id)!.rows.push(toRow(r))
    }
    groups = [...map.values()].sort((a, b) => (g.direction === 'DESC' ? -1 : 1) * compare(a.key, b.key))
    groups = orderGroups(groups, view.groupOrder, view.type === 'kanban', (key) => ({ key, rows: [] }))
  } else groups = [{ key: null, rows: limited.map(toRow) }]

  const summarizeRows = (rs: Row[]) => {
    const out: Record<string, unknown> = {}
    for (const [col, name] of Object.entries(view.summaries ?? {})) {
      const c = normalize(col)
      const values = rs.map((r) => (c in r.values ? r.values[c] : valueOf(c, envFor(r.file))))
      out[c] = safe(() => summarize(String(name), values, config), `${columnLabel(config, c)}: ${name}`)
    }
    return out
  }
  const summaries = summarizeRows(groups.flatMap((g) => g.rows))
  if (view.groupBy?.property && view.summaries) for (const g of groups) g.summaries = summarizeRows(g.rows)

  return { columns, groups, summaries, total: rows.length, errors: [...errors] }
}

export const SUMMARIES = ['Average', 'Min', 'Max', 'Sum', 'Range', 'Median', 'Stddev', 'Earliest', 'Latest', 'Checked', 'Unchecked', 'Empty', 'Filled', 'Unique'] as const
export const SUMMARY_LABELS: Record<string, string> = {
  Average: tx('Среднее'), Min: tx('Минимум'), Max: tx('Максимум'), Sum: tx('Сумма'), Range: tx('Размах'), Median: tx('Медиана'), Stddev: tx('Ст. отклонение'),
  Earliest: tx('Самая ранняя'), Latest: tx('Самая поздняя'), Checked: tx('Отмечено'), Unchecked: tx('Не отмечено'), Empty: tx('Пустых'), Filled: tx('Заполнено'), Unique: tx('Уникальных'),
}

function summarize(name: string, values: unknown[], config: BaseConfig): unknown {
  const nums = values.map(toNumber).filter((x) => !Number.isNaN(x) && x !== null)
  const filled = values.filter((v) => !isEmpty(v))
  const sorted = [...filled].sort(compare)
  const round = (x: number) => Math.round(x * 1000) / 1000
  switch (name) {
    case 'Average':
      return nums.length ? round(nums.reduce((s, x) => s + x, 0) / nums.length) : null
    case 'Sum':
      return round(nums.reduce((s, x) => s + x, 0))
    case 'Min':
      return nums.length ? Math.min(...nums) : null
    case 'Max':
      return nums.length ? Math.max(...nums) : null
    case 'Range':
      return nums.length ? round(Math.max(...nums) - Math.min(...nums)) : null
    case 'Median': {
      const s = [...nums].sort((a, b) => a - b)
      return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : round((s[s.length / 2 - 1] + s[s.length / 2]) / 2)) : null
    }
    case 'Stddev': {
      if (!nums.length) return null
      const mean = nums.reduce((s, x) => s + x, 0) / nums.length
      return round(Math.sqrt(nums.reduce((s, x) => s + (x - mean) ** 2, 0) / nums.length))
    }
    case 'Earliest':
      return sorted[0] ?? null
    case 'Latest':
      return sorted[sorted.length - 1] ?? null
    case 'Checked':
      return values.filter((v) => v === true).length
    case 'Unchecked':
      return values.filter((v) => v !== true).length
    case 'Empty':
      return values.length - filled.length
    case 'Filled':
      return filled.length
    case 'Unique':
      return new Set(filled.map(display)).size
  }
  const custom = config.summaries?.[name]
  if (custom == null) throw new Error(tx('неизвестная сводка'))
  const none: FileInfo = { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: {} }
  return evaluate(String(custom), { row: none, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined, vars: { values } })
}

/** What a new note needs to show up in the view: the folder and properties its `and` filters ask for (Obsidian's "New" in a base). */
export function newNoteDefaults(config: BaseConfig, view: BaseView): { folder: string; props: Record<string, unknown> } {
  const props: Record<string, unknown> = {}
  let folder = ''
  const conds: string[] = []
  const walk = (f: Filter | undefined) => {
    if (typeof f === 'string') conds.push(f)
    else if (f && typeof f === 'object') f.and?.forEach(walk) // or / not: no single value satisfies them
  }
  walk(config.filters)
  walk(view.filters)
  for (const c of conds) {
    const inFolder = /^\s*file\.inFolder\(\s*["']([^"']+)["']\s*\)\s*$/.exec(c)
    const tag = /^\s*file\.hasTag\(\s*["']#?([^"']+)["']\s*\)\s*$/.exec(c)
    const eq = /^\s*(?:note\.)?([\p{L}\p{N}_-]+)\s*==?\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?|true|false))\s*$/u.exec(c)
    if (inFolder) folder = inFolder[1].replace(/\/+$/, '')
    else if (tag) props.tags = [...((props.tags as string[]) ?? []), tag[1]]
    else if (eq && !['file', 'formula', 'this'].includes(eq[1])) props[eq[1]] = eq[4] === undefined ? (eq[2] ?? eq[3]) : eq[4] === 'true' ? true : eq[4] === 'false' ? false : Number(eq[4])
  }
  return { folder, props }
}

/** Converts a DateValue, Date, ISO date string, or ms timestamp into local `YYYY-MM-DD`; null if not a valid date. */
export function toCalendarDay(v: unknown): string | null {
  if (v == null || v === '') return null
  if (Array.isArray(v)) return toCalendarDay(v[0])
  if (v instanceof DateValue) {
    const d = v.d
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 1e10) {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  if (typeof v === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim())
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
      const dt = new Date(y, mo - 1, d)
      if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return `${m[1]}-${m[2]}-${m[3]}`
    }
  }
  return null
}

/** Month grid (35 or 42 cells starting Monday) for Calendar View (`month` is 0-based). */
export function monthGrid(year: number, month: number): { date: string; day: number; inMonth: boolean }[] {
  const first = new Date(year, month, 1)
  const offset = (first.getDay() + 6) % 7 // Monday = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const total = Math.ceil((offset + daysInMonth) / 7) * 7
  const cells: { date: string; day: number; inMonth: boolean }[] = []
  for (let i = 0; i < total; i++) {
    const d = new Date(year, month, 1 - offset + i)
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    cells.push({ date, day: d.getDate(), inMonth: d.getMonth() === month })
  }
  return cells
}

export type Swimlane = { key: unknown; id: string; columns: { key: unknown; rows: Row[] }[]; count: number }

/** Partitions kanban columns horizontally by evaluated `swimlaneCol` (empty lane sorted last). */
export function splitSwimlanes(columns: { key: unknown; rows: Row[] }[], swimlaneCol: string): Swimlane[] {
  const colKey = normalize(swimlaneCol)
  const keys = new Map<string, unknown>()
  for (const c of columns) {
    for (const r of c.rows) {
      const v = r.values[colKey]
      const id = groupId(v)
      if (!keys.has(id)) keys.set(id, v)
    }
  }
  const ordered = [...keys.entries()].sort(([idA, a], [idB, b]) => {
    if (!idA && idB) return 1
    if (idA && !idB) return -1
    return compare(a, b)
  })
  if (!ordered.length) ordered.push(['', null])
  return ordered.map(([id, key]) => {
    const laneCols = columns.map((c) => ({ key: c.key, rows: c.rows.filter((r) => groupId(r.values[colKey]) === id) }))
    return { key, id, columns: laneCols, count: laneCols.reduce((n, c) => n + c.rows.length, 0) }
  })
}

/** `text` with the first ```lang block whose body is `body` given `next` as its body; null if there is no such block. */
export function replaceCodeBlock(text: string, lang: string, body: string, next: string): string | null {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})\s*(\S*)\s*$/.exec(lines[i])
    if (!open || open[2].toLowerCase() !== lang) continue
    const end = lines.findIndex((l, j) => j > i && l.trim().startsWith(open[1]) && l.trim() === l.trim()[0].repeat(l.trim().length))
    if (end < 0) return null
    if (lines.slice(i + 1, end).join('\n').trimEnd() === body.trimEnd()) {
      return [...lines.slice(0, i + 1), ...next.replace(/\n+$/, '').split('\n'), ...lines.slice(end)].join('\n')
    }
    i = end
  }
  return null
}
