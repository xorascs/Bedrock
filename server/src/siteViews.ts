// Read-only server-side renderers for Obsidian Bases (.base / ```base) and Canvas (.canvas) on the public site.
// Evaluates strictly over already-published pages and attachments — unpublished vault content is never exposed.
import { parse as parseYamlDoc } from 'yaml'

export type SitePageRow = {
  path: string
  url: string
  title: string
  props: Record<string, unknown>
  tags: string[]
  links: string[]
  updated?: number
}

export type BaseRenderCtx = {
  rows: SitePageRow[]
  resolvePage: (target: string) => SitePageRow | undefined
  resolveImage: (target: string) => string | null
  lang: 'ru' | 'en'
  fixedView?: string
  esc: (s: string) => string
}

export type CanvasRenderCtx = {
  resolvePage: (target: string) => { url: string; title: string; body: string } | undefined
  resolveImage: (target: string) => string | null
  renderMarkdown: (md: string) => string
  sectionOf: (body: string, sub: string) => string
  lang: 'ru' | 'en'
  esc: (s: string) => string
}

type Filter = string | { and?: Filter[]; or?: Filter[]; not?: Filter[] }
type BaseView = {
  type?: string
  name?: string
  limit?: number
  filters?: Filter
  order?: string[]
  sort?: { property: string; direction?: 'ASC' | 'DESC' }[]
  groupBy?: { property: string; direction?: 'ASC' | 'DESC' }
  swimlaneBy?: string
  dateProperty?: string
  image?: string
  groupOrder?: string[]
  hiddenGroups?: string[]
}
type BaseDoc = {
  publish?: boolean
  filters?: Filter
  properties?: Record<string, { displayName?: string }>
  views?: BaseView[]
}

const VALID_VIEWS = new Set(['table', 'cards', 'list', 'kanban', 'calendar'])
const CANVAS_COLORS: Record<string, string> = {
  '1': '#c43245',
  '2': '#c46e0a',
  '3': '#b58900',
  '4': '#2f8c5a',
  '5': '#0d7480',
  '6': '#7c4dff',
}
const SAFE_COLOR = /^#[0-9a-f]{3,8}$/i

export function parseBaseImageProps(yamlText: string): string[] {
  try {
    const raw = parseYamlDoc(yamlText, { uniqueKeys: false, maxAliasCount: 50 }) as BaseDoc | null
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.views)) return []
    return [...new Set(raw.views.map((v) => (typeof v?.image === 'string' ? v.image.trim() : '')).filter(Boolean))]
  } catch {
    return []
  }
}

/** Safe plain-text summary of a .canvas file (group labels + text cards only; never raw JSON or unpublished file paths). */
export function canvasPlainSummary(jsonText: string): string {
  const { nodes } = parseCanvasJson(jsonText)
  const parts: string[] = []
  for (const n of nodes) {
    if (n.type === 'group' && typeof n.label === 'string' && n.label.trim()) parts.push(n.label.trim())
    else if (n.type === 'text' && typeof n.text === 'string' && n.text.trim()) parts.push(n.text.trim())
  }
  return parts.join(' ')
}

export function parseBasePublishFlag(yamlText: string): boolean | undefined {
  try {
    const raw = parseYamlDoc(yamlText, { uniqueKeys: false, maxAliasCount: 50 }) as Record<string, unknown> | null
    if (raw && typeof raw === 'object' && typeof raw.publish === 'boolean') return raw.publish
  } catch {}
  return undefined
}

export function parseCanvasJson(text: string): {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  properties: Record<string, unknown>
} {
  try {
    const raw = JSON.parse(text) as { nodes?: unknown; edges?: unknown; properties?: unknown }
    const nodes = Array.isArray(raw?.nodes) ? (raw.nodes.filter((n) => n && typeof n === 'object') as CanvasNode[]) : []
    const edges = Array.isArray(raw?.edges) ? (raw.edges.filter((e) => e && typeof e === 'object') as CanvasEdge[]) : []
    const properties = raw?.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties) ? (raw.properties as Record<string, unknown>) : {}
    return { nodes, edges, properties }
  } catch {
    return { nodes: [], edges: [], properties: {} }
  }
}

type CanvasNode = {
  id: string
  type: 'text' | 'file' | 'link' | 'group'
  x: number
  y: number
  width: number
  height: number
  color?: string
  text?: string
  file?: string
  subpath?: string
  url?: string
  label?: string
}

type CanvasEdge = {
  id: string
  fromNode: string
  toNode: string
  fromSide?: 'top' | 'right' | 'bottom' | 'left'
  toSide?: 'top' | 'right' | 'bottom' | 'left'
  fromEnd?: 'none' | 'arrow'
  toEnd?: 'none' | 'arrow'
  color?: string
  label?: string
}

// --- Read-only Base evaluator & HTML renderer ---

const normCol = (p: string) => (/^(file|note|formula)\./.test(p) ? p : `note.${p}`)
const fileName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const baseName = (p: string) => fileName(p).replace(/\.md$/i, '')
const folderOfPath = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const extOf = (p: string) => (p.includes('.') ? p.slice(p.lastIndexOf('.') + 1) : '')

function readField(row: SitePageRow, rawKey: string): unknown {
  const k = normCol(rawKey.trim())
  if (k === 'file.name') return fileName(row.path)
  if (k === 'file.basename') return baseName(row.path)
  if (k === 'file.path') return row.path
  if (k === 'file.folder') return folderOfPath(row.path)
  if (k === 'file.ext') return extOf(row.path)
  if (k === 'file.tags') return row.tags
  if (k === 'file.links') return row.links
  if (k === 'file.mtime' || k === 'file.ctime') return row.updated ? new Date(row.updated).toISOString().slice(0, 10) : ''
  if (k.startsWith('note.')) return row.props[k.slice(5)]
  return undefined
}

function unquote(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\(["'\\])/g, '$1')
  }
  return t
}

function parseLiteral(s: string): unknown {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return unquote(t)
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  return t
}

function evalCond(expr: string, row: SitePageRow, resolvePage: BaseRenderCtx['resolvePage']): boolean {
  let s = expr.trim()
  if (!s) return true
  let neg = false
  while (s.startsWith('!')) {
    neg = !neg
    s = s.slice(1).trim()
  }
  const res = evalPositiveCond(s, row, resolvePage)
  return neg ? !res : res
}

function evalPositiveCond(s: string, row: SitePageRow, resolvePage: BaseRenderCtx['resolvePage']): boolean {
  let m: RegExpExecArray | null
  if ((m = /^file\.inFolder\(\s*("[^"]*"|'[^']*')\s*\)$/.exec(s))) {
    const folder = unquote(m[1]).replace(/^\/+|\/+$/g, '').toLowerCase()
    if (!folder) return true
    const p = row.path.toLowerCase()
    return p.startsWith(`${folder}/`)
  }
  if ((m = /^file\.hasTag\(\s*("[^"]*"|'[^']*')\s*\)$/.exec(s))) {
    const want = unquote(m[1]).replace(/^#/, '').toLowerCase()
    return row.tags.some((t) => t.toLowerCase() === want || t.toLowerCase().startsWith(`${want}/`))
  }
  if ((m = /^file\.hasLink\(\s*("[^"]*"|'[^']*')\s*\)$/.exec(s))) {
    const raw = unquote(m[1]).replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0]
    const target = resolvePage(raw)?.path.toLowerCase() ?? raw.toLowerCase()
    return row.links.some((l) => l.toLowerCase() === target || baseName(l).toLowerCase() === baseName(target).toLowerCase())
  }
  if ((m = /^([\w.-]+)\.isEmpty\(\s*\)$/.exec(s))) {
    const v = readField(row, m[1])
    return v == null || v === '' || (Array.isArray(v) && v.length === 0)
  }
  if ((m = /^([\w.-]+)\.(contains|startsWith|endsWith)\(\s*("[^"]*"|'[^']*')\s*\)$/.exec(s))) {
    const v = readField(row, m[1])
    const needle = unquote(m[3]).toLowerCase()
    if (Array.isArray(v)) return m[2] === 'contains' && v.some((x) => String(x).toLowerCase() === needle)
    const str = String(v ?? '').toLowerCase()
    if (m[2] === 'contains') return str.includes(needle)
    if (m[2] === 'startsWith') return str.startsWith(needle)
    return str.endsWith(needle)
  }
  if ((m = /^([\w.-]+)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(s))) {
    const left = readField(row, m[1])
    const right = parseLiteral(m[3])
    const op = m[2]
    const ln = typeof left === 'number' ? left : Number(left)
    const rn = typeof right === 'number' ? right : Number(right)
    const numOk = left !== '' && left != null && right !== '' && right != null && !Number.isNaN(ln) && !Number.isNaN(rn) && typeof left !== 'boolean'
    if (op === '==') return numOk ? ln === rn : String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase()
    if (op === '!=') return numOk ? ln !== rn : String(left ?? '').toLowerCase() !== String(right ?? '').toLowerCase()
    if (numOk) {
      if (op === '>') return ln > rn
      if (op === '>=') return ln >= rn
      if (op === '<') return ln < rn
      return ln <= rn
    }
    const cmp = String(left ?? '').localeCompare(String(right ?? ''), 'ru', { numeric: true })
    if (op === '>') return cmp > 0
    if (op === '>=') return cmp >= 0
    if (op === '<') return cmp < 0
    return cmp <= 0
  }
  const v = readField(row, s)
  return Boolean(v && (!Array.isArray(v) || v.length > 0))
}

function passesFilter(f: Filter | undefined, row: SitePageRow, resolvePage: BaseRenderCtx['resolvePage']): boolean {
  if (f == null) return true
  if (typeof f === 'string') return evalCond(f, row, resolvePage)
  if (typeof f !== 'object') return true
  if (f.and && !f.and.every((x) => passesFilter(x, row, resolvePage))) return false
  if (f.or && !f.or.some((x) => passesFilter(x, row, resolvePage))) return false
  if (f.not && f.not.some((x) => passesFilter(x, row, resolvePage))) return false
  return true
}

function textVal(v: unknown): string {
  if (v == null) return ''
  if (Array.isArray(v)) return v.map(textVal).filter(Boolean).join(', ')
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v)
}

function toDay(v: unknown): string | null {
  const s = textVal(Array.isArray(v) ? v[0] : v).trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function colTitle(doc: BaseDoc, col: string, lang: 'ru' | 'en'): string {
  const short = col.replace(/^note\./, '')
  const named = doc.properties?.[col]?.displayName ?? doc.properties?.[short]?.displayName
  if (named) return named
  const ru: Record<string, string> = { 'file.name': 'Имя файла', 'file.basename': 'Имя', 'file.path': 'Путь', 'file.folder': 'Папка', 'file.tags': 'Теги', 'file.mtime': 'Изменён', 'file.ctime': 'Создан' }
  const en: Record<string, string> = { 'file.name': 'File', 'file.basename': 'Name', 'file.path': 'Path', 'file.folder': 'Folder', 'file.tags': 'Tags', 'file.mtime': 'Modified', 'file.ctime': 'Created' }
  return (lang === 'en' ? en : ru)[col] ?? short
}

function renderCellHtml(row: SitePageRow, col: string, ctx: BaseRenderCtx): string {
  if (col === 'file.name' || col === 'file.basename') {
    return `<a class="internal" href="${ctx.esc(row.url)}">${ctx.esc(row.title)}</a>`
  }
  const v = readField(row, col)
  if (v == null || v === '') return ''
  if (typeof v === 'boolean') return `<input type="checkbox" disabled${v ? ' checked' : ''}>`
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        const s = textVal(item)
        if (!s) return ''
        if (col === 'file.tags' || col === 'note.tags' || s.startsWith('#')) return `<span class="sb-chip">#${ctx.esc(s.replace(/^#/, ''))}</span>`
        return `<span class="sb-chip">${renderScalarHtml(s, ctx)}</span>`
      })
      .join(' ')
  }
  return renderScalarHtml(textVal(v), ctx)
}

function renderScalarHtml(s: string, ctx: BaseRenderCtx): string {
  const wiki = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(s.trim())
  if (wiki) {
    const p = ctx.resolvePage(wiki[1].split('#')[0])
    const label = wiki[2] || baseName(wiki[1])
    return p ? `<a class="internal" href="${ctx.esc(p.url)}">${ctx.esc(label)}</a>` : ctx.esc(label)
  }
  if (/^https?:\/\//i.test(s.trim())) {
    const u = s.trim()
    return `<a href="${ctx.esc(u)}" rel="noopener noreferrer">${ctx.esc(u)}</a>`
  }
  return ctx.esc(s)
}

function sortRows(rows: SitePageRow[], sorts: BaseView['sort']): SitePageRow[] {
  const list = [...rows]
  const active = (sorts ?? []).filter((s) => s?.property)
  list.sort((a, b) => {
    for (const s of active) {
      const av = textVal(readField(a, s.property))
      const bv = textVal(readField(b, s.property))
      const cmp = av.localeCompare(bv, 'ru', { numeric: true })
      if (cmp) return s.direction === 'DESC' ? -cmp : cmp
    }
    return a.path.localeCompare(b.path, 'ru', { numeric: true })
  })
  return list
}

function groupRows(rows: SitePageRow[], view: BaseView): { key: string; rows: SitePageRow[] }[] {
  if (!view.groupBy?.property) return [{ key: '', rows }]
  const prop = view.groupBy.property
  const map = new Map<string, SitePageRow[]>()
  for (const r of rows) {
    const k = textVal(readField(r, prop))
    const bucket = map.get(k)
    if (bucket) bucket.push(r)
    else map.set(k, [r])
  }
  const hidden = new Set((view.hiddenGroups ?? []).map(String))
  let entries = [...map.entries()].sort(([a], [b]) => {
    const c = a.localeCompare(b, 'ru', { numeric: true })
    return view.groupBy?.direction === 'DESC' ? -c : c
  })
  if (view.groupOrder?.length) {
    const byId = new Map(entries)
    const listed: [string, SitePageRow[]][] = []
    for (const k of view.groupOrder) {
      const hit = byId.get(k)
      if (hit) listed.push([k, hit])
      else if (view.type === 'kanban') listed.push([k, []])
    }
    entries = [...listed, ...entries.filter(([k]) => !view.groupOrder!.includes(k))]
  }
  return entries.filter(([k]) => !hidden.has(k)).map(([key, rs]) => ({ key, rows: rs }))
}

function renderOneBaseView(doc: BaseDoc, view: BaseView, ctx: BaseRenderCtx): string {
  const type = VALID_VIEWS.has(String(view.type)) ? String(view.type) : 'table'
  const filtered = ctx.rows.filter((r) => passesFilter(doc.filters, r, ctx.resolvePage) && passesFilter(view.filters, r, ctx.resolvePage))
  const sorted = sortRows(filtered, view.sort)
  const limited = view.limit && view.limit > 0 ? sorted.slice(0, view.limit) : sorted
  const cols = (view.order?.length ? view.order : ['file.name']).map(normCol)
  const emptyText = ctx.lang === 'en' ? 'No published pages match this view' : 'Нет опубликованных страниц для этого вида'
  const emptyGroup = ctx.lang === 'en' ? '(empty)' : '(пусто)'
  if (!limited.length && type !== 'kanban') return `<p class="sb-empty">${ctx.esc(emptyText)}</p>`

  const groups = groupRows(limited, view)
  const grouped = !!view.groupBy?.property

  if (type === 'cards') {
    return groups
      .map((g) => {
        const head = grouped ? `<h3 class="sb-group">${ctx.esc(g.key || emptyGroup)} <span class="sb-count">${g.rows.length}</span></h3>` : ''
        const cards = g.rows
          .map((r) => {
            const rawImg = view.image ? textVal(readField(r, view.image)).trim() : ''
            const img = rawImg ? (/^https?:\/\/\S+$/i.test(rawImg) ? rawImg : ctx.resolveImage(rawImg.replace(/^!?\[\[|\]\]$/g, '').split('|')[0])) : null
            const cover = img ? `<div class="sb-card-cover"><img src="${ctx.esc(img)}" alt="" loading="lazy"></div>` : ''
            const propsHtml = cols
              .filter((c) => c !== 'file.name' && c !== 'file.basename')
              .map((c) => {
                const v = renderCellHtml(r, c, ctx)
                return v ? `<div class="sb-card-prop"><span>${ctx.esc(colTitle(doc, c, ctx.lang))}</span>${v}</div>` : ''
              })
              .join('')
            return `<div class="sb-card">${cover}<a class="internal sb-card-title" href="${ctx.esc(r.url)}">${ctx.esc(r.title)}</a>${propsHtml}</div>`
          })
          .join('')
        return `${head}<div class="sb-cards">${cards}</div>`
      })
      .join('')
  }

  if (type === 'list') {
    return groups
      .map((g) => {
        const head = grouped ? `<h3 class="sb-group">${ctx.esc(g.key || emptyGroup)} <span class="sb-count">${g.rows.length}</span></h3>` : ''
        const items = g.rows
          .map((r) => {
            const extra = cols
              .filter((c) => c !== 'file.name' && c !== 'file.basename')
              .map((c) => renderCellHtml(r, c, ctx))
              .filter(Boolean)
              .map((h) => `<span class="sb-list-meta">${h}</span>`)
              .join('')
            return `<li><a class="internal" href="${ctx.esc(r.url)}">${ctx.esc(r.title)}</a>${extra}</li>`
          })
          .join('')
        return `${head}<ul class="sb-list">${items}</ul>`
      })
      .join('')
  }

  if (type === 'kanban' && grouped) {
    const cardHtml = (r: SitePageRow) => {
      const propsHtml = cols
        .filter((c) => c !== 'file.name' && c !== 'file.basename')
        .map((c) => {
          const v = renderCellHtml(r, c, ctx)
          return v ? `<div class="sb-card-prop"><span>${ctx.esc(colTitle(doc, c, ctx.lang))}</span>${v}</div>` : ''
        })
        .join('')
      return `<div class="sb-card"><a class="internal sb-card-title" href="${ctx.esc(r.url)}">${ctx.esc(r.title)}</a>${propsHtml}</div>`
    }
    if (view.swimlaneBy) {
      const laneKeys = [...new Set(limited.map((r) => textVal(readField(r, view.swimlaneBy!))))].sort((a, b) => (!a && b ? 1 : a && !b ? -1 : a.localeCompare(b, 'ru', { numeric: true })))
      const noLane = ctx.lang === 'en' ? '(no lane)' : '(без дорожки)'
      return `<div class="sb-lanes">${laneKeys
        .map((lane) => {
          const colsHtml = groups
            .map((g) => {
              const items = g.rows.filter((r) => textVal(readField(r, view.swimlaneBy!)) === lane)
              return `<div class="sb-col"><div class="sb-col-head">${ctx.esc(g.key || emptyGroup)} <span class="sb-count">${items.length}</span></div>${items.map(cardHtml).join('')}</div>`
            })
            .join('')
          return `<div class="sb-lane"><div class="sb-lane-head">${ctx.esc(lane || noLane)}</div><div class="sb-kanban">${colsHtml}</div></div>`
        })
        .join('')}</div>`
    }
    return `<div class="sb-kanban">${groups
      .map((g) => `<div class="sb-col"><div class="sb-col-head">${ctx.esc(g.key || emptyGroup)} <span class="sb-count">${g.rows.length}</span></div>${g.rows.map(cardHtml).join('')}</div>`)
      .join('')}</div>`
  }

  if (type === 'calendar' && view.dateProperty) {
    const byDate = new Map<string, SitePageRow[]>()
    const dates: string[] = []
    for (const r of limited) {
      const day = toDay(readField(r, view.dateProperty))
      if (!day) continue
      dates.push(day)
      const list = byDate.get(day)
      if (list) list.push(r)
      else byDate.set(day, [r])
    }
    dates.sort()
    const anchor = dates.length ? new Date(`${dates[dates.length - 1]}T00:00:00Z`) : new Date()
    const y = anchor.getUTCFullYear()
    const mo = anchor.getUTCMonth()
    const first = new Date(Date.UTC(y, mo, 1))
    const offset = (first.getUTCDay() + 6) % 7
    const daysInMonth = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()
    const total = Math.ceil((offset + daysInMonth) / 7) * 7
    const wdays = ctx.lang === 'en' ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
    const label = new Intl.DateTimeFormat(ctx.lang === 'en' ? 'en-US' : 'ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first)
    const cells: string[] = []
    for (let i = 0; i < total; i++) {
      const d = new Date(Date.UTC(y, mo, 1 - offset + i))
      const iso = d.toISOString().slice(0, 10)
      const inMo = d.getUTCMonth() === mo
      const items = (byDate.get(iso) ?? []).map((r) => `<a class="internal sb-cal-ev" href="${ctx.esc(r.url)}">${ctx.esc(r.title)}</a>`).join('')
      cells.push(`<div class="sb-cal-cell${inMo ? '' : ' is-out'}"><div class="sb-cal-day">${d.getUTCDate()}</div>${items}</div>`)
    }
    return `<div class="sb-cal"><div class="sb-cal-title">${ctx.esc(label[0].toUpperCase() + label.slice(1))}</div><div class="sb-cal-wdays">${wdays.map((w) => `<div>${w}</div>`).join('')}</div><div class="sb-cal-grid">${cells.join('')}</div></div>`
  }

  // Default: Table
  const thead = `<thead><tr>${cols.map((c) => `<th>${ctx.esc(colTitle(doc, c, ctx.lang))}</th>`).join('')}</tr></thead>`
  const tbody = groups
    .map((g) => {
      const gh = grouped ? `<tr class="sb-group-row"><td colspan="${cols.length}">${ctx.esc(g.key || emptyGroup)} <span class="sb-count">${g.rows.length}</span></td></tr>` : ''
      const rs = g.rows.map((r) => `<tr>${cols.map((c) => `<td>${renderCellHtml(r, c, ctx)}</td>`).join('')}</tr>`).join('')
      return gh + rs
    })
    .join('')
  return `<div class="sb-table-wrap"><table class="sb-table">${thead}<tbody>${tbody}</tbody></table></div>`
}

/** Renders a .base file or ```base block to read-only Frost-and-slate HTML. */
export function renderSiteBase(yamlText: string, ctx: BaseRenderCtx): string {
  let doc: BaseDoc = {}
  try {
    const parsed = parseYamlDoc(yamlText, { uniqueKeys: false, maxAliasCount: 50 })
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed as BaseDoc
  } catch {
    return `<div class="site-base sb-empty">${ctx.esc(ctx.lang === 'en' ? 'Invalid base YAML' : 'Ошибка YAML базы')}</div>`
  }
  const views = Array.isArray(doc.views) && doc.views.length ? doc.views : [{ type: 'table', name: ctx.lang === 'en' ? 'Table' : 'Таблица' }]
  const pick = ctx.fixedView ? views.filter((v) => String(v.name ?? '') === ctx.fixedView) : views
  const shown = pick.length ? pick : [views[0]]
  const tabs =
    shown.length > 1
      ? `<div class="sb-tabs">${shown.map((v, i) => `<button type="button" class="sb-tab${i === 0 ? ' is-on' : ''}" data-sb-tab="${i}">${ctx.esc(String(v.name ?? `View ${i + 1}`))}</button>`).join('')}</div>`
      : ''
  const panels = shown
    .map((v, i) => `<div class="sb-panel" data-sb-panel="${i}"${i > 0 ? ' hidden' : ''}>${renderOneBaseView(doc, v, ctx)}</div>`)
    .join('')
  return `<div class="site-base">${tabs}${panels}</div>`
}

// --- Read-only Canvas renderer ---

function nodeColor(c?: string): string {
  if (!c) return ''
  if (CANVAS_COLORS[c]) return CANVAS_COLORS[c]
  return SAFE_COLOR.test(c.trim()) ? c.trim() : ''
}

function anchorPoint(n: CanvasNode, side?: string): [number, number] {
  if (side === 'top') return [n.x + n.width / 2, n.y]
  if (side === 'bottom') return [n.x + n.width / 2, n.y + n.height]
  if (side === 'left') return [n.x, n.y + n.height / 2]
  if (side === 'right') return [n.x + n.width, n.y + n.height / 2]
  return [n.x + n.width / 2, n.y + n.height / 2]
}

function sideNormal(side?: string): [number, number] {
  if (side === 'top') return [0, -1]
  if (side === 'bottom') return [0, 1]
  if (side === 'left') return [-1, 0]
  if (side === 'right') return [1, 0]
  return [1, 0]
}

/** Renders an Obsidian .canvas file to a pan/zoomable read-only Frost-and-slate board. */
export function renderSiteCanvas(jsonText: string, ctx: CanvasRenderCtx): string {
  const { nodes, edges } = parseCanvasJson(jsonText)
  if (!nodes.length) {
    return `<div class="site-canvas sc-empty">${ctx.esc(ctx.lang === 'en' ? 'Empty canvas' : 'Пустой холст')}</div>`
  }
  const pad = 40
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const n of nodes) {
    const x = Number(n.x) || 0, y = Number(n.y) || 0, w = Number(n.width) || 240, h = Number(n.height) || 120
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x + w > maxX) maxX = x + w
    if (y + h > maxY) maxY = y + h
  }
  const ox = minX - pad
  const oy = minY - pad
  const boardW = Math.max(320, Math.round(maxX - minX + pad * 2))
  const boardH = Math.max(220, Math.round(maxY - minY + pad * 2))
  const byId = new Map(nodes.map((n) => [n.id, n]))

  const edgeSvg = edges
    .map((e) => {
      const a = byId.get(e.fromNode)
      const b = byId.get(e.toNode)
      if (!a || !b) return ''
      const [x1, y1] = anchorPoint(a, e.fromSide ?? 'right')
      const [x2, y2] = anchorPoint(b, e.toSide ?? 'left')
      const [nx1, ny1] = sideNormal(e.fromSide ?? 'right')
      const [nx2, ny2] = sideNormal(e.toSide ?? 'left')
      const dist = Math.max(40, Math.min(180, Math.hypot(x2 - x1, y2 - y1) * 0.4))
      const sx1 = x1 - ox, sy1 = y1 - oy, sx2 = x2 - ox, sy2 = y2 - oy
      const c1x = sx1 + nx1 * dist, c1y = sy1 + ny1 * dist
      const c2x = sx2 + nx2 * dist, c2y = sy2 + ny2 * dist
      const stroke = nodeColor(e.color) || 'var(--border-strong)'
      const markerEnd = e.toEnd === 'none' ? '' : ' marker-end="url(#sc-arrow)"'
      const markerStart = e.fromEnd === 'arrow' ? ' marker-start="url(#sc-arrow)"' : ''
      const mx = (sx1 + sx2) / 2, my = (sy1 + sy2) / 2
      const lbl = e.label ? `<g transform="translate(${mx.toFixed(1)},${my.toFixed(1)})"><text class="sc-edge-label" text-anchor="middle" dy="4">${ctx.esc(e.label)}</text></g>` : ''
      return `<path d="M${sx1.toFixed(1)},${sy1.toFixed(1)} C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${sx2.toFixed(1)},${sy2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2"${markerStart}${markerEnd}/>${lbl}`
    })
    .join('')

  const sortedNodes = [...nodes].sort((a, b) => (a.type === 'group' ? -1 : 0) - (b.type === 'group' ? -1 : 0))
  const nodesHtml = sortedNodes
    .map((n) => {
      const x = Math.round((Number(n.x) || 0) - ox)
      const y = Math.round((Number(n.y) || 0) - oy)
      const w = Math.round(Number(n.width) || 240)
      const h = Math.round(Number(n.height) || 120)
      const color = nodeColor(n.color)
      const style = `left:${x}px;top:${y}px;width:${w}px;height:${h}px${color ? `;--sc-c:${color}` : ''}`
      if (n.type === 'group') {
        return `<div class="sc-node sc-group" style="${style}"><div class="sc-group-label">${ctx.esc(n.label ?? '')}</div></div>`
      }
      let inner = ''
      if (n.type === 'text') {
        inner = `<div class="sc-body">${ctx.renderMarkdown(String(n.text ?? ''))}</div>`
      } else if (n.type === 'file' && n.file) {
        const img = ctx.resolveImage(n.file)
        if (img) {
          inner = `<div class="sc-media"><img src="${ctx.esc(img)}" alt="${ctx.esc(baseName(n.file))}" loading="lazy"></div>`
        } else {
          const page = ctx.resolvePage(n.file)
          if (page) {
            const snippet = n.subpath ? ctx.sectionOf(page.body, n.subpath.replace(/^#/, '')) : page.body
            inner = `<div class="sc-file-head"><a class="internal" href="${ctx.esc(page.url)}">${ctx.esc(page.title)}</a></div><div class="sc-body">${ctx.renderMarkdown(snippet)}</div>`
          } else {
            inner = `<div class="sc-file-head sc-muted">${ctx.esc(baseName(n.file))}</div>`
          }
        }
      } else if (n.type === 'link' && n.url) {
        const u = String(n.url).trim()
        inner = /^https?:\/\//i.test(u)
          ? `<div class="sc-body"><a href="${ctx.esc(u)}" rel="noopener noreferrer">${ctx.esc(u)}</a></div>`
          : `<div class="sc-body">${ctx.esc(u)}</div>`
      }
      return `<div class="sc-node sc-${ctx.esc(n.type)}${color ? ' has-color' : ''}" style="${style}">${inner}</div>`
    })
    .join('')

  const resetLabel = ctx.lang === 'en' ? 'Fit' : 'По размеру'
  return `<div class="site-canvas" data-w="${boardW}" data-h="${boardH}"><div class="sc-toolbar"><button type="button" class="sc-btn" data-sc="in">+</button><button type="button" class="sc-btn" data-sc="out">−</button><button type="button" class="sc-btn" data-sc="fit">${resetLabel}</button></div><div class="sc-viewport"><div class="sc-stage" style="width:${boardW}px;height:${boardH}px"><svg class="sc-edges" width="${boardW}" height="${boardH}" viewBox="0 0 ${boardW} ${boardH}"><defs><marker id="sc-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="context-stroke"/></marker></defs>${edgeSvg}</svg>${nodesHtml}</div></div></div>`
}
