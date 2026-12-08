// Messages and date locale come from the client (the app calls setExprLocale with its i18n); the server keeps Russian.
type Tx = (ru: string, ...args: unknown[]) => string
const format: Tx = (s, ...a) => (a.length ? s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < a.length ? String(a[Number(i)]) : m)) : s)
export let tx: Tx = format
let LOCALE = 'ru'
export function setExprLocale(t: Tx, locale: string) {
  tx = t
  LOCALE = locale
}
// Obsidian Bases formula language: parser (Pratt) and evaluator. https://help.obsidian.md/bases/functions

export type FileInfo = {
  path: string
  ctime: number
  mtime: number
  size: number
  tags: string[]
  /** Paths (or unresolved targets) this file links to / embeds. */
  links: string[]
  embeds: string[]
  props: Record<string, unknown>
}

export type Env = {
  row: FileInfo
  /** The base itself, or the note embedding it. */
  self?: FileInfo
  /** Value of formula `name` for the current row. */
  formula: (name: string) => unknown
  /** [[target]] -> path, or null when nothing matches. */
  resolve: (target: string) => string | null
  backlinks: (path: string) => string[]
  /** All files, for file("path"). */
  file: (path: string) => FileInfo | undefined
  vars?: Record<string, unknown>
}

export class Link {
  path: string
  display?: string
  constructor(path: string, display?: string) {
    this.path = path
    this.display = display
  }
  toString() {
    return this.display ?? baseName(this.path)
  }
}

/** A file in an expression (file, this.file, link.asFile()). */
export class FileRef {
  info: FileInfo
  constructor(info: FileInfo) {
    this.info = info
  }
  toString() {
    return baseName(this.info.path)
  }
}

/** `this`: the base (or embedding note) seen as a row: this.file, this.note, this.status. */
class Row {
  info: FileInfo
  constructor(info: FileInfo) {
    this.info = info
  }
}

/** A date property / value; `time` false for date-only values (shown without the time). */
export class DateValue {
  d: Date
  time: boolean
  constructor(d: Date, time: boolean) {
    this.d = d
    this.time = time
  }
  toString() {
    const p = (n: number) => String(n).padStart(2, '0')
    const day = `${this.d.getFullYear()}-${p(this.d.getMonth() + 1)}-${p(this.d.getDate())}`
    return this.time ? `${day} ${p(this.d.getHours())}:${p(this.d.getMinutes())}` : day
  }
}

/** A span of time: date − date, duration("3d"). Counts as milliseconds in arithmetic. */
export class Duration {
  ms: number
  constructor(ms: number) {
    this.ms = ms
  }
  toString() {
    const units: [string, number][] = [['d', 864e5], ['h', 36e5], ['m', 6e4], ['s', 1e3]]
    let rest = Math.abs(this.ms)
    const out: string[] = []
    for (const [u, k] of units) {
      const n = Math.floor(rest / k)
      if (n) out.push(`${n}${u}`)
      rest -= n * k
    }
    return (this.ms < 0 ? '-' : '') + (out.join(' ') || '0s')
  }
}

/** image(), icon(), html(): rendered by the view instead of shown as text. */
export class Rich {
  kind: 'image' | 'icon' | 'html' | 'bar'
  src: string
  /** bar(): the filled share, 0..1. */
  value: number
  constructor(kind: Rich['kind'], src: string, value = 0) {
    this.kind = kind
    this.src = src
    this.value = value
  }
  /** A bar reads as its percentage in text, CSV and JSON ("75%"); the others as their source. */
  toString() {
    return this.kind === 'bar' ? `${Math.round(this.value * 100)}%` : this.src
  }
}

const FORMULA = Symbol('formula')

// --- tokens ---

type Tok = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string } | { t: 're'; v: RegExp } | { t: 'end' }
const OPS = ['&&', '||', '==', '!=', '>=', '<=', '>', '<', '+', '-', '*', '/', '%', '^', '!', '(', ')', '[', ']', ',', '.', '=']

function lex(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  const prevAllowsRegex = () => {
    const p = out[out.length - 1]
    return !p || (p.t === 'op' && p.v !== ')' && p.v !== ']')
  }
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i))!
      out.push({ t: 'num', v: Number(m[0]) })
      i += m[0].length
    } else if (c === '"' || c === "'") {
      let s = ''
      i++
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < src.length) {
          i++
          s += src[i] === 'n' ? '\n' : src[i] === 't' ? '\t' : src[i]
        } else s += src[i]
        i++
      }
      if (src[i] !== c) throw new Error(tx('Не закрыта кавычка'))
      i++
      out.push({ t: 'str', v: s })
    } else if (/[\p{L}_$]/u.test(c)) {
      const m = /^[\p{L}\p{N}_$]+/u.exec(src.slice(i))!
      out.push({ t: 'id', v: m[0] })
      i += m[0].length
    } else if (c === '/' && prevAllowsRegex()) {
      const m = /^\/((?:\\.|[^/\\\n])+)\/([gimsuy]*)/.exec(src.slice(i))
      if (!m) throw new Error(tx('Неверное регулярное выражение'))
      out.push({ t: 're', v: new RegExp(m[1], m[2]) })
      i += m[0].length
    } else {
      const op = OPS.find((o) => src.startsWith(o, i))
      if (!op) throw new Error(tx("Непонятный символ «{0}»", c))
      out.push({ t: 'op', v: op === '=' ? '==' : op })
      i += op.length
    }
  }
  out.push({ t: 'end' })
  return out
}

// --- parser ---

export type Node =
  | { k: 'lit'; v: unknown }
  | { k: 'id'; name: string }
  | { k: 'member'; obj: Node; name: string }
  | { k: 'index'; obj: Node; idx: Node }
  | { k: 'call'; fn: Node; args: Node[] }
  | { k: 'list'; items: Node[] }
  | { k: 'un'; op: string; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }

const BP: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '>': 4, '<': 4, '>=': 4, '<=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '^': 8 } // ^ above unary minus (7): -2 ^ 2 = -4

const cache = new Map<string, Node>()

export function parse(src: string): Node {
  const hit = cache.get(src)
  if (hit) return hit
  const toks = lex(src)
  let pos = 0
  const peek = () => toks[pos]
  const isOp = (v: string) => {
    const t = toks[pos]
    return t.t === 'op' && t.v === v
  }
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(tx("Ожидалось «{0}»", v))
    pos++
  }
  const args = (close: string): Node[] => {
    const out: Node[] = []
    while (!isOp(close)) {
      out.push(expr(0))
      if (!isOp(close)) expect(',')
    }
    pos++
    return out
  }
  const primary = (): Node => {
    const t = toks[pos++]
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v }
    if (t.t === 're') return { k: 'lit', v: t.v }
    if (t.t === 'id') return { k: 'id', name: t.v }
    if (t.t === 'op' && t.v === '(') {
      const e = expr(0)
      expect(')')
      return e
    }
    if (t.t === 'op' && t.v === '[') return { k: 'list', items: args(']') }
    if (t.t === 'op' && (t.v === '!' || t.v === '-')) return { k: 'un', op: t.v, a: expr(7) }
    throw new Error(t.t === 'end' ? tx('Выражение оборвалось') : tx('Неожиданный символ'))
  }
  const postfix = (n: Node): Node => {
    for (;;) {
      if (isOp('.')) {
        pos++
        const t = toks[pos++]
        if (t.t !== 'id') throw new Error(tx('После точки ожидалось имя'))
        n = { k: 'member', obj: n, name: t.v }
      } else if (isOp('(')) {
        pos++
        n = { k: 'call', fn: n, args: args(')') }
      } else if (isOp('[')) {
        pos++
        const idx = expr(0)
        expect(']')
        n = { k: 'index', obj: n, idx }
      } else return n
    }
  }
  const expr = (min: number): Node => {
    let left = postfix(primary())
    for (;;) {
      const t = peek()
      const bp = t.t === 'op' ? BP[t.v] : undefined
      if (bp === undefined || bp <= min) return left
      pos++
      const op = (t as { v: string }).v
      left = { k: 'bin', op, a: left, b: expr(op === '^' ? bp - 1 : bp) } // ^ is right-associative
    }
  }
  const tree = expr(0)
  if (peek().t !== 'end') throw new Error(tx('Лишнее в конце выражения'))
  cache.set(src, tree)
  return tree
}

// --- evaluator ---

export function evaluate(src: string | Node, env: Env): unknown {
  return ev(typeof src === 'string' ? parse(src) : src, env)
}

function ev(n: Node, env: Env): unknown {
  switch (n.k) {
    case 'lit':
      return n.v
    case 'list':
      return n.items.map((i) => ev(i, env))
    case 'id':
      return ident(n.name, env)
    case 'member':
      return member(ev(n.obj, env), n.name, env)
    case 'index': {
      const obj = ev(n.obj, env)
      const idx = ev(n.idx, env)
      if (Array.isArray(obj) && typeof idx === 'number') return obj[idx < 0 ? obj.length + idx : idx] ?? null
      return member(obj, String(idx), env)
    }
    case 'un': {
      const a = ev(n.a, env)
      return n.op === '!' ? !truthy(a) : -toNumber(a)
    }
    case 'bin':
      if (n.op === '&&') return truthy(ev(n.a, env)) && truthy(ev(n.b, env))
      if (n.op === '||') {
        const a = ev(n.a, env)
        return truthy(a) ? a : ev(n.b, env)
      }
      return binary(n.op, ev(n.a, env), ev(n.b, env))
    case 'call':
      return call(n, env)
  }
}

function ident(name: string, env: Env): unknown {
  if (env.vars && name in env.vars) return env.vars[name]
  if (name === 'file') return new FileRef(env.row)
  if (name === 'note') return env.row.props
  if (name === 'formula') return FORMULA
  if (name === 'this') return env.self ? new Row(env.self) : null
  if (name === 'true') return true
  if (name === 'false') return false
  if (name === 'null') return null
  return prop(env.row.props, name)
}

function member(obj: unknown, name: string, env: Env): unknown {
  if (obj === FORMULA) return env.formula(name)
  if (obj instanceof Row) {
    if (name === 'file') return new FileRef(obj.info)
    if (name === 'note') return obj.info.props
    return prop(obj.info.props, name)
  }
  if (obj instanceof FileRef) return fileField(obj.info, name, env)
  if (obj instanceof Duration) {
    const per: Record<string, number> = { years: 365.25 * 864e5, months: 30.44 * 864e5, weeks: 6048e5, days: 864e5, hours: 36e5, minutes: 6e4, seconds: 1e3, milliseconds: 1 }
    return name in per ? Math.trunc(obj.ms / per[name]) : null
  }
  if (obj instanceof DateValue) {
    const d = obj.d
    const fields: Record<string, number> = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(), millisecond: d.getMilliseconds() }
    return name in fields ? fields[name] : null
  }
  if (name === 'length' && (typeof obj === 'string' || Array.isArray(obj))) return obj.length
  if (obj && typeof obj === 'object' && !Array.isArray(obj) && !(obj instanceof Link)) return prop(obj as Record<string, unknown>, name)
  return null
}

/** A property value as an expression sees it: [[links]] become links, date strings dates. */
function prop(props: Record<string, unknown>, name: string): unknown {
  return name in props ? typed(props[name]) : null
}

export function typed(v: unknown): unknown {
  if (v === undefined) return null
  if (typeof v === 'string') {
    const link = /^\[\[([^\]|#]+)(?:[#^][^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(v.trim())
    if (link) return new Link(link[1].trim(), link[2])
    const date = parseDate(v)
    if (date) return date
  }
  if (Array.isArray(v)) return v.map(typed)
  return v
}

function parseDate(s: string): DateValue | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s.trim())
  if (!m) return null
  const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
  return Number.isNaN(d.getTime()) ? null : new DateValue(d, m[4] !== undefined)
}

function fileField(f: FileInfo, name: string, env: Env): unknown {
  const slash = f.path.lastIndexOf('/')
  const file = f.path.slice(slash + 1)
  const dot = file.lastIndexOf('.')
  switch (name) {
    case 'name':
      return file
    case 'basename':
      return dot > 0 ? file.slice(0, dot) : file
    case 'path':
      return f.path
    case 'folder':
      return slash < 0 ? '' : f.path.slice(0, slash)
    case 'ext':
      return dot > 0 ? file.slice(dot + 1) : ''
    case 'size':
      return f.size
    case 'ctime':
      return new DateValue(new Date(f.ctime), true)
    case 'mtime':
      return new DateValue(new Date(f.mtime), true)
    case 'tags':
      return f.tags.map((t) => `#${t}`)
    case 'links':
      return f.links.map((p) => new Link(p))
    case 'embeds':
      return f.embeds.map((p) => new Link(p))
    case 'backlinks':
      return env.backlinks(f.path).map((p) => new Link(p))
    case 'properties':
      return f.props
    case 'file':
      return new FileRef(f)
  }
  return null
}

// --- calls ---

/** A variable holding one of these is callable; `site` is the call's node, stable per formula text (calc's acc() keys on it). */
export type VarFn = (args: unknown[], site: object) => unknown

function call(n: Extract<Node, { k: 'call' }>, env: Env): unknown {
  const own = n.fn.k === 'id' ? env.vars?.[n.fn.name] : undefined
  if (typeof own === 'function') return (own as VarFn)(n.args.map((a) => ev(a, env)), n)
  if (n.fn.k === 'id' && !(env.vars && n.fn.name in env.vars)) return globalFn(n.fn.name, n.args.map((a) => ev(a, env)), env)
  if (n.fn.k !== 'member') throw new Error(tx('Это нельзя вызвать'))
  const recv = ev(n.fn.obj, env)
  const name = n.fn.name
  // filter / map / reduce take an expression run per element (value, index, acc)
  if (Array.isArray(recv) && (name === 'filter' || name === 'map' || name === 'reduce')) {
    const run = (node: Node, vars: Record<string, unknown>) => ev(node, { ...env, vars: { ...env.vars, ...vars } })
    if (name === 'filter') return recv.filter((value, index) => truthy(run(n.args[0], { value, index })))
    if (name === 'map') return recv.map((value, index) => run(n.args[0], { value, index }))
    let acc = n.args[1] ? ev(n.args[1], env) : null
    recv.forEach((value, index) => (acc = run(n.args[0], { value, index, acc })))
    return acc
  }
  return method(recv, name, n.args.map((a) => ev(a, env)), env)
}

function globalFn(name: string, a: unknown[], env: Env): unknown {
  switch (name) {
    case 'if':
      return truthy(a[0]) ? a[1] : (a[2] ?? null)
    case 'now':
      return new DateValue(new Date(), true)
    case 'today': {
      const d = new Date()
      return new DateValue(new Date(d.getFullYear(), d.getMonth(), d.getDate()), false)
    }
    case 'date':
      return a[0] instanceof DateValue ? a[0] : (parseDate(String(a[0] ?? '')) ?? null)
    case 'number':
      return toNumber(a[0])
    case 'list':
      return Array.isArray(a[0]) ? a[0] : a[0] == null ? [] : [a[0]]
    case 'link': {
      const target = a[0] instanceof FileRef ? a[0].info.path : String(a[0] ?? '')
      return new Link(env.resolve(target) ?? target, a[1] == null ? undefined : String(a[1]))
    }
    case 'file': {
      const target = a[0] instanceof Link ? a[0].path : String(a[0] ?? '')
      const f = env.file(env.resolve(target) ?? target)
      return f ? new FileRef(f) : null
    }
    case 'min':
    case 'max': {
      const nums = a.flat().map(toNumber).filter((x) => !Number.isNaN(x))
      return nums.length ? Math[name](...nums) : null
    }
    // Math as plain functions too (Bases has them as number methods): round(x, digits), floor, ceil, abs, sqrt, pow, log.
    case 'round': {
      const k = 10 ** (toNumber(a[1]) || 0)
      return Math.round(toNumber(a[0]) * k) / k
    }
    case 'floor':
    case 'ceil':
    case 'abs':
    case 'sqrt':
      return Math[name](toNumber(a[0]))
    // Game-design helpers, Unity-style.
    case 'clamp': {
      const [x, p, q] = [toNumber(a[0]), toNumber(a[1]), toNumber(a[2])]
      return Math.min(Math.max(x, Math.min(p, q)), Math.max(p, q)) // lo > hi: the bounds swap
    }
    case 'lerp': {
      const t = Math.min(1, Math.max(0, toNumber(a[2]))) // Mathf.Lerp clamps t
      return toNumber(a[0]) + (toNumber(a[1]) - toNumber(a[0])) * t
    }
    case 'smoothstep': {
      const [e0, e1, x] = [toNumber(a[0]), toNumber(a[1]), toNumber(a[2])]
      if (e0 === e1) return x < e0 ? 0 : 1
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
      return t * t * (3 - 2 * t)
    }
    case 'norm': {
      const total = numbers([a[1]].flat(Infinity)).reduce((s, x) => s + x, 0)
      return total === 0 ? 0 : toNumber(a[0]) / total
    }
    case 'sum':
      return numbers(a.flat(Infinity)).reduce((s, x) => s + x, 0)
    case 'avg': {
      const xs = numbers(a.flat(Infinity))
      return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null
    }
    case 'pow':
      return toNumber(a[0]) ** toNumber(a[1])
    case 'log':
      return a[1] == null ? Math.log(toNumber(a[0])) : Math.log(toNumber(a[0])) / Math.log(toNumber(a[1]))
    case 'duration': {
      if (a[0] instanceof Duration) return a[0]
      const ms = typeof a[0] === 'number' ? a[0] : durationMs(String(a[0] ?? ''))
      return ms == null ? null : new Duration(ms)
    }
    case 'random':
      return Math.random()
    case 'escapeHTML':
      return display(a[0]).replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)
    case 'image': {
      const v = a[0] instanceof Link ? a[0].path : a[0] instanceof FileRef ? a[0].info.path : a[0]
      return v == null || v === '' ? null : new Rich('image', String(v))
    }
    case 'icon':
    case 'html':
      return a[0] == null || a[0] === '' ? null : new Rich(name, display(a[0]))
    case 'bar': {
      // bar(done, total, label?): a progress bar, drawn by the view (no HTML in the value), clamped to 0..100%
      const done = toNumber(a[0]), total = toNumber(a[1])
      const share = total > 0 && Number.isFinite(done) ? Math.min(1, Math.max(0, done / total)) : 0
      return new Rich('bar', a[2] == null ? `${Number.isFinite(done) ? display(done) : 0} / ${total > 0 ? display(total) : 0}` : display(a[2]), share)
    }
  }
  throw new Error(tx("Неизвестная функция {0}()", name))
}

function method(recv: unknown, name: string, a: unknown[], env: Env): unknown {
  // any value
  if (name === 'isTruthy') return truthy(recv)
  if (name === 'toString') return display(recv)
  if (name === 'isEmpty') return isEmpty(recv)
  if (name === 'isType') return typeName(recv) === String(a[0])

  if (recv instanceof FileRef) {
    const f = recv.info
    switch (name) {
      case 'hasTag':
        return a.some((t) => {
          const tag = String(t).replace(/^#/, '').toLowerCase()
          return f.tags.some((x) => x.toLowerCase() === tag || x.toLowerCase().startsWith(`${tag}/`))
        })
      case 'inFolder': {
        const folder = String(a[0] ?? '').replace(/\/+$/, '')
        return !folder || f.path.startsWith(`${folder}/`)
      }
      case 'hasProperty':
        return String(a[0]) in f.props
      case 'hasLink': {
        const target = linkPath(a[0], env)
        return !!target && f.links.includes(target)
      }
      case 'asLink':
        return new Link(f.path, a[0] == null ? undefined : String(a[0]))
    }
  }
  if (recv instanceof Link) {
    if (name === 'asFile') {
      const f = env.file(recv.path)
      return f ? new FileRef(f) : null
    }
    if (name === 'linksTo') {
      const target = linkPath(a[0], env)
      return !!target && !!env.file(recv.path)?.links.includes(target)
    }
  }
  if (recv instanceof Duration) {
    if (name === 'abs') return new Duration(Math.abs(recv.ms))
    if (name === 'format') return recv.toString()
  }
  if (recv instanceof DateValue) {
    switch (name) {
      case 'date':
        return new DateValue(new Date(recv.d.getFullYear(), recv.d.getMonth(), recv.d.getDate()), false)
      case 'time':
        return recv.toString().slice(11) || '00:00'
      case 'format':
        return formatDate(recv.d, String(a[0] ?? 'YYYY-MM-DD'))
      case 'relative':
        return relative(recv.d)
    }
  }
  if (typeof recv === 'string') {
    const s = recv
    const arg = String(a[0] ?? '')
    switch (name) {
      case 'contains':
        return s.includes(arg)
      case 'containsAll':
        return a.every((x) => s.includes(String(x)))
      case 'containsAny':
        return a.some((x) => s.includes(String(x)))
      case 'startsWith':
        return s.startsWith(arg)
      case 'endsWith':
        return s.endsWith(arg)
      case 'lower':
        return s.toLowerCase()
      case 'upper':
        return s.toUpperCase()
      case 'title':
        return s.replace(/(^|\s)(\p{L})/gu, (_, sp, ch) => sp + ch.toUpperCase())
      case 'trim':
        return s.trim()
      case 'replace':
        return a[0] instanceof RegExp ? s.replace(a[0], String(a[1] ?? '')) : s.split(arg).join(String(a[1] ?? ''))
      case 'repeat':
        return s.repeat(Math.max(0, toNumber(a[0]) || 0))
      case 'reverse':
        return [...s].reverse().join('')
      case 'slice':
        return s.slice(toNumber(a[0]) || 0, a[1] == null ? undefined : toNumber(a[1]))
      case 'split':
        return a[0] instanceof RegExp ? s.split(a[0]) : s.split(arg)
    }
  }
  if (recv instanceof RegExp && name === 'matches') return recv.test(String(a[0] ?? ''))
  if (typeof recv === 'number') {
    switch (name) {
      case 'abs':
        return Math.abs(recv)
      case 'ceil':
        return Math.ceil(recv)
      case 'floor':
        return Math.floor(recv)
      case 'round': {
        const k = 10 ** (toNumber(a[0]) || 0)
        return Math.round(recv * k) / k
      }
      case 'toFixed':
        return recv.toFixed(Math.min(100, Math.max(0, toNumber(a[0]) || 0)))
    }
  }
  if (Array.isArray(recv)) {
    switch (name) {
      case 'contains':
        return recv.some((x) => equal(x, a[0]))
      case 'containsAll':
        return a.every((y) => recv.some((x) => equal(x, y)))
      case 'containsAny':
        return a.some((y) => recv.some((x) => equal(x, y)))
      case 'flat':
        return recv.flat(Infinity)
      case 'join':
        return recv.map(display).join(a[0] == null ? ', ' : String(a[0]))
      case 'reverse':
        return [...recv].reverse()
      case 'sort':
        return [...recv].sort(compare)
      case 'unique':
        return recv.filter((x, i) => recv.findIndex((y) => equal(x, y)) === i)
      case 'slice':
        return recv.slice(toNumber(a[0]) || 0, a[1] == null ? undefined : toNumber(a[1]))
      case 'sum':
        return numbers(recv).reduce((s, x) => s + x, 0)
      case 'mean':
      case 'average': {
        const xs = numbers(recv)
        return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null
      }
      case 'min':
      case 'max': {
        const xs = numbers(recv)
        return xs.length ? Math[name](...xs) : null
      }
    }
  }
  if (recv && typeof recv === 'object' && !Array.isArray(recv)) {
    if (name === 'keys') return Object.keys(recv)
    if (name === 'values') return Object.values(recv).map(typed)
  }
  throw new Error(tx("{0} не умеет .{1}()", typeName(recv), name))
}

const linkPath = (v: unknown, env: Env): string | null =>
  v instanceof FileRef ? v.info.path : v instanceof Link ? v.path : v instanceof Row ? v.info.path : v == null ? null : env.resolve(String(v))

// --- values ---

export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0
  return !!v
}

export function isEmpty(v: unknown): boolean {
  if (v == null || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === 'object' && v.constructor === Object) return Object.keys(v).length === 0
  return false
}

function typeName(v: unknown): string {
  if (v == null) return 'null'
  if (Array.isArray(v)) return 'list'
  if (v instanceof DateValue) return 'date'
  if (v instanceof Duration) return 'duration'
  if (v instanceof Link) return 'link'
  if (v instanceof FileRef) return 'file'
  if (v instanceof RegExp) return 'regexp'
  return typeof v === 'object' ? 'object' : typeof v
}

export function toNumber(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v instanceof DateValue) return v.d.getTime()
  if (v instanceof Duration) return v.ms
  if (typeof v === 'string' && v.trim() !== '') return Number(v)
  return Number.NaN
}

const numbers = (xs: unknown[]) => xs.map(toNumber).filter((x) => !Number.isNaN(x))

/** Text for a cell, a join() or string concatenation. */
export function display(v: unknown): string {
  if (v == null) return ''
  if (Array.isArray(v)) return v.map(display).join(', ')
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6)
  if (typeof v === 'object' && v.constructor === Object) return JSON.stringify(v)
  return String(v)
}

const key = (v: unknown) => (v instanceof DateValue ? v.d.getTime() : v instanceof Duration ? v.ms : v instanceof Link ? v.path.toLowerCase() : v instanceof FileRef ? v.info.path.toLowerCase() : v)

export function equal(a: unknown, b: unknown): boolean {
  ;[a, b] = coerceDates(a, b)
  if (a instanceof Link && typeof b === 'string') return a.path.toLowerCase() === b.toLowerCase() || baseName(a.path).toLowerCase() === b.toLowerCase()
  if (b instanceof Link && typeof a === 'string') return equal(b, a)
  if (typeof a === 'number' && typeof b === 'string') return a === Number(b)
  if (typeof b === 'number' && typeof a === 'string') return b === Number(a)
  return key(a) === key(b)
}

/** Sort order: nothing last, then numbers, dates and text in natural order. */
export function compare(a: unknown, b: unknown): number {
  ;[a, b] = coerceDates(a, b)
  const ea = isEmpty(a), eb = isEmpty(b)
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1
  const ka = key(a), kb = key(b)
  if (typeof ka === 'number' && typeof kb === 'number') return ka - kb
  if (typeof ka === 'boolean' && typeof kb === 'boolean') return Number(ka) - Number(kb)
  return display(a).localeCompare(display(b), 'ru', { numeric: true, sensitivity: 'base' })
}

function coerceDates(a: unknown, b: unknown): [unknown, unknown] {
  if (a instanceof DateValue && typeof b === 'string') return [a, parseDate(b) ?? b]
  if (b instanceof DateValue && typeof a === 'string') return [parseDate(a) ?? a, b]
  return [a, b]
}

function binary(op: string, a: unknown, b: unknown): unknown {
  switch (op) {
    case '==':
      return equal(a, b)
    case '!=':
      return !equal(a, b)
    case '>':
      return !isEmpty(a) && !isEmpty(b) && compare(a, b) > 0
    case '<':
      return !isEmpty(a) && !isEmpty(b) && compare(a, b) < 0
    case '>=':
      return !isEmpty(a) && !isEmpty(b) && compare(a, b) >= 0
    case '<=':
      return !isEmpty(a) && !isEmpty(b) && compare(a, b) <= 0
  }
  // dates: date ± "1 week", date − date (milliseconds)
  if (a instanceof DateValue && (op === '+' || op === '-')) {
    if (b instanceof DateValue && op === '-') return new Duration(a.d.getTime() - b.d.getTime())
    const wholeDays = b instanceof Duration && b.ms % 864e5 === 0
    if (b instanceof Duration) b = b.ms
    const shifted = typeof b === 'string' ? shift(a.d, b, op === '-' ? -1 : 1) : typeof b === 'number' ? new Date(a.d.getTime() + (op === '-' ? -b : b)) : null
    const withTime = typeof b === 'number' ? !wholeDays : !!parts(b as string)?.some(([, u]) => 'hms'.includes(u))
    return shifted ? new DateValue(shifted, a.time || withTime) : null
  }
  if (op === '+' && (typeof a === 'string' || typeof b === 'string')) return display(a) + display(b)
  if (op === '+' && Array.isArray(a)) return a.concat(b)
  if ((op === '+' || op === '-') && a instanceof Duration && b instanceof Duration) return new Duration(a.ms + (op === '-' ? -b.ms : b.ms))
  const x = toNumber(a), y = toNumber(b)
  if (Number.isNaN(x) || Number.isNaN(y)) return null
  switch (op) {
    case '+':
      return x + y
    case '-':
      return x - y
    case '*':
      return x * y
    case '/':
      return y === 0 ? null : x / y
    case '%':
      return y === 0 ? null : x % y
    case '^':
      return x ** y
  }
  return null
}

const UNITS: [RegExp, string][] = [
  [/^(y|yr|yrs|years?)$/, 'y'],
  [/^(M|months?)$/, 'M'],
  [/^(w|weeks?)$/, 'w'],
  [/^(d|days?)$/, 'd'],
  [/^(h|hours?)$/, 'h'],
  [/^(m|mins?|minutes?)$/, 'm'],
  [/^(s|secs?|seconds?)$/, 's'],
]

function parts(s: string): [number, string][] | null {
  const out: [number, string][] = []
  const re = /(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const unit = UNITS.find(([r]) => r.test(m![2]) || r.test(m![2].toLowerCase()))
    if (!unit) return null
    out.push([Number(m[1]), m[2] === 'M' ? 'M' : unit[1]])
  }
  return out.length ? out : null
}

function shift(d: Date, s: string, sign: number): Date | null {
  const p = parts(s)
  if (!p) return null
  const r = new Date(d)
  for (const [n, u] of p) {
    const k = n * sign
    if (u === 'y') r.setFullYear(r.getFullYear() + k)
    else if (u === 'M') r.setMonth(r.getMonth() + k)
    else if (u === 'w') r.setDate(r.getDate() + 7 * k)
    else if (u === 'd') r.setDate(r.getDate() + k)
    else if (u === 'h') r.setHours(r.getHours() + k)
    else if (u === 'm') r.setMinutes(r.getMinutes() + k)
    else r.setSeconds(r.getSeconds() + k)
  }
  return r
}

function durationMs(s: string): number | null {
  const p = parts(s)
  const ms: Record<string, number> = { y: 365.25 * 864e5, M: 30.44 * 864e5, w: 7 * 864e5, d: 864e5, h: 36e5, m: 6e4, s: 1e3 }
  return p ? p.reduce((t, [n, u]) => t + n * ms[u], 0) : null
}

/** Moment.js tokens (as in Obsidian): YYYY Q MMMM MMM MM M Do DD D DDDD dddd ddd dd d E w ww HH H hh h mm m ss s SSS A a X x Z ZZ, [literal]. */
export function formatDate(d: Date, f: string): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  const name = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, o).format(d)
  // "5 декабря" but "декабрь 2026": after a day the month takes the genitive (Moment's Russian locale does the same)
  const genitive = /D[oD]?(\[[^\]]*\]|\s)+MMMM?/.test(f)
  const month = (style: 'long' | 'short') =>
    genitive ? new Intl.DateTimeFormat(LOCALE, { month: style, day: 'numeric' }).formatToParts(d).find((x) => x.type === 'month')!.value : name({ month: style })
  const start = new Date(d.getFullYear(), 0, 1)
  const doy = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - start.getTime()) / 864e5) + 1
  const iso = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  iso.setUTCDate(iso.getUTCDate() + 4 - (iso.getUTCDay() || 7))
  const week = Math.ceil(((iso.getTime() - Date.UTC(iso.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7)
  const tz = -d.getTimezoneOffset()
  const zone = (sep: string) => `${tz < 0 ? '-' : '+'}${p(Math.floor(Math.abs(tz) / 60))}${sep}${p(Math.abs(tz) % 60)}`
  const h12 = d.getHours() % 12 || 12
  const ordinal = (n: number) => (LOCALE === 'ru' ? `${n}-е` : n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')))
  const map: Record<string, () => string> = {
    YYYY: () => String(d.getFullYear()), YY: () => p(d.getFullYear() % 100), Q: () => String(Math.floor(d.getMonth() / 3) + 1),
    MMMM: () => month('long'), MMM: () => month('short').replace('.', ''), MM: () => p(d.getMonth() + 1), M: () => String(d.getMonth() + 1),
    Do: () => ordinal(d.getDate()), DDDD: () => p(doy, 3), DDD: () => String(doy), DD: () => p(d.getDate()), D: () => String(d.getDate()),
    dddd: () => name({ weekday: 'long' }), ddd: () => name({ weekday: 'short' }), dd: () => name({ weekday: 'short' }).slice(0, 2), d: () => String(d.getDay()), E: () => String(d.getDay() || 7),
    ww: () => p(week), w: () => String(week), WW: () => p(week), W: () => String(week),
    HH: () => p(d.getHours()), H: () => String(d.getHours()), hh: () => p(h12), h: () => String(h12),
    mm: () => p(d.getMinutes()), m: () => String(d.getMinutes()), ss: () => p(d.getSeconds()), s: () => String(d.getSeconds()), SSS: () => p(d.getMilliseconds(), 3),
    A: () => (d.getHours() < 12 ? 'AM' : 'PM'), a: () => (d.getHours() < 12 ? 'am' : 'pm'),
    X: () => String(Math.floor(d.getTime() / 1000)), x: () => String(d.getTime()), ZZ: () => zone(''), Z: () => zone(':'),
  }
  return f.replace(/\[([^\]]*)\]|YYYY|YY|Q|MMMM|MMM|MM|M|Do|DDDD|DDD|DD|D|dddd|ddd|dd|d|E|ww|w|WW|W|HH|H|hh|h|mm|m|ss|s|SSS|A|a|X|x|ZZ|Z/g, (t, lit) => (lit !== undefined ? lit : map[t]()))
}

function relative(d: Date): string {
  const diff = d.getTime() - Date.now()
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]]
  const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' })
  for (const [unit, ms] of steps) if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit)
  return rtf.format(Math.round(diff / 1000), 'second')
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
