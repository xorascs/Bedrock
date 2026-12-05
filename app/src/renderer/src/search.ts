import { tx } from './i18n.ts'
// Vault search with Obsidian's syntax: words (AND), "phrases", -exclude, OR, (groups), /regex/, operators
// file: path: content: tag: line: block: section: task: task-todo: task-done: match-case: ignore-case: (each takes a word
// or a (subquery)), and [property], [property:value], [property:null], [property:<5], [property:>=2024-01-01].
// Text matching ignores diacritics (café = cafe, ё = е; й stays й).

export type SearchNote = { id: string; path: string; text: string; tags: string[]; props: Record<string, unknown> }
type Test = (note: SearchNote) => boolean
type Match = (s: string) => boolean

export type Query = {
  test: Test
  /** Does a line show a hit (for the snippets under each result)? */
  hit: Match
  /** Relevance, higher first: a hit in the file name, then the number of matching lines. */
  score: (note: SearchNote) => number
  /** The query in words, one condition per line, nested conditions indented with two spaces. */
  explain: string[]
}

const OPERATORS = ['file', 'path', 'content', 'tag', 'line', 'block', 'section', 'task', 'task-todo', 'task-done', 'match-case', 'ignore-case'] as const
type Op = (typeof OPERATORS)[number]

type Node =
  | { t: 'and' | 'or'; items: Node[] }
  | { t: 'not'; item: Node }
  | { t: 'text'; raw: string; match: Match }
  | { t: 'op'; op: Op; item: Node }
  | { t: 'tag'; tag: string; re: RegExp }
  | { t: 'prop'; raw: string; test: (props: Record<string, unknown>) => boolean }

type Tok = { k: '(' | ')' | 'OR' | '-' | 'op' | 'word'; v: string }

const OP_PREFIX = new RegExp(`^(${OPERATORS.join('|')}):`)
const WORD = /^(?:"(?:\\.|[^"\\])*"?|\/(?:\\.|[^/\n])+\/[gimsuy]*|\[[^\]]*\]?|[^\s()]+)/
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]/

function lex(input: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < input.length) {
    const rest = input.slice(i)
    const ch = input[i]
    let m: RegExpExecArray | null
    if (/\s/.test(ch)) i++
    else if (ch === '(' || ch === ')') (out.push({ k: ch, v: ch }), i++)
    else if (ch === '-' && i + 1 < input.length && !/\s/.test(input[i + 1])) (out.push({ k: '-', v: ch }), i++)
    else if ((m = /^OR(?=[\s()]|$)/.exec(rest))) (out.push({ k: 'OR', v: 'OR' }), (i += 2))
    else if ((m = OP_PREFIX.exec(rest))) (out.push({ k: 'op', v: m[1] }), (i += m[0].length))
    else {
      m = WORD.exec(rest)!
      out.push({ k: 'word', v: m[0] })
      i += m[0].length
    }
  }
  return out
}

function group(t: 'and' | 'or', items: (Node | null)[]): Node | null {
  const list = items.filter((x): x is Node => !!x)
  return list.length > 1 ? { t, items: list } : (list[0] ?? null)
}

function parse(tokens: Tok[], matchCase: boolean): Node | null {
  let pos = 0
  const peek = () => tokens[pos]
  const or = (cs: boolean): Node | null => {
    const items = [and(cs)]
    while (peek()?.k === 'OR') {
      pos++
      items.push(and(cs))
    }
    return group('or', items)
  }
  const and = (cs: boolean): Node | null => {
    const items: (Node | null)[] = []
    while (peek() && peek().k !== ')' && peek().k !== 'OR') items.push(unary(cs))
    return group('and', items)
  }
  const unary = (cs: boolean): Node | null => {
    const tok = tokens[pos++]
    if (!tok || tok.k === ')' || tok.k === 'OR') {
      pos--
      return null
    }
    if (tok.k === '-') {
      const item = unary(cs)
      return item && { t: 'not', item }
    }
    if (tok.k === '(') {
      const inner = or(cs)
      if (peek()?.k === ')') pos++
      return inner
    }
    if (tok.k === 'op') {
      const op = tok.v as Op
      const item = unary(op === 'match-case' ? true : op === 'ignore-case' ? false : cs)
      if (op !== 'tag') return item && { t: 'op', op, item }
      if (item?.t !== 'text') return null
      const tag = item.raw.replace(/^#/, '').toLowerCase()
      return { t: 'tag', tag, re: new RegExp(`(?:^|\\s)#${escapeRe(tag)}(?![\\p{L}\\p{N}_-])`, 'iu') }
    }
    return word(tok.v, cs)
  }
  const items: (Node | null)[] = []
  while (pos < tokens.length) {
    items.push(or(matchCase))
    if (peek()?.k === ')') pos++ // a stray ")"
  }
  return group('and', items)
}

function word(raw: string, cs: boolean): Node {
  if (raw.startsWith('[')) return { t: 'prop', raw, test: property(raw.slice(1, raw.endsWith(']') ? -1 : undefined)) }
  return { t: 'text', raw, match: matcher(raw, cs) }
}

/** `matchCase` is the default for words outside match-case: / ignore-case: (the panel's "Аа" toggle). */
export function parseQuery(input: string, matchCase = false): Query | null {
  const root = parse(lex(input), matchCase)
  if (!root) return null
  const hits: Match[] = []
  const nameHits: Match[] = []
  collectHits(root, true, hits, nameHits)
  const hit: Match = (s) => hits.some((h) => h(s))
  const explain: string[] = []
  describe(root, 0, false, explain)
  return {
    test: (n) => onNote(root, n),
    hit,
    score: (n) => (nameHits.some((h) => h(n.path.split('/').pop()!)) ? 10 : 0) + n.text.split('\n').filter(hit).length,
    explain,
  }
}

function units(op: Op, n: SearchNote): string[] {
  const lines = () => n.text.split('\n')
  switch (op) {
    case 'file': return [n.path.split('/').pop()!]
    case 'path': return [n.path]
    case 'line': return lines()
    case 'block': return n.text.split(/\n[ \t]*\n/)
    case 'section': return n.text.split(/^(?=#{1,6}\s)/m)
    case 'task': return lines().filter((l) => TASK.test(l))
    case 'task-todo': return lines().filter((l) => TASK.exec(l)?.[1] === ' ')
    case 'task-done': return lines().filter((l) => /[^ ]/.test(TASK.exec(l)?.[1] ?? ' '))
    default: return [n.text]
  }
}

function onNote(node: Node, n: SearchNote): boolean {
  switch (node.t) {
    case 'and': return node.items.every((x) => onNote(x, n))
    case 'or': return node.items.some((x) => onNote(x, n))
    case 'not': return !onNote(node.item, n)
    case 'text': return node.match(n.text) || node.match(n.path)
    case 'tag': return n.tags.some((t) => t.toLowerCase() === node.tag || t.toLowerCase().startsWith(`${node.tag}/`))
    case 'prop': return node.test(n.props)
    case 'op':
      if (node.op === 'match-case' || node.op === 'ignore-case') return onNote(node.item, n)
      return units(node.op, n).some((u) => onText(node.item, u))
  }
}

/** Inside an operator's scope (a line, a block, a file name…): every condition must hold in that one piece of text. */
function onText(node: Node, s: string): boolean {
  switch (node.t) {
    case 'and': return node.items.every((x) => onText(x, s))
    case 'or': return node.items.some((x) => onText(x, s))
    case 'not': return !onText(node.item, s)
    case 'text': return node.match(s)
    case 'tag': return node.re.test(s)
    case 'prop': return false
    case 'op': return onText(node.item, s)
  }
}

function collectHits(node: Node, positive: boolean, hits: Match[], nameHits: Match[]) {
  if (node.t === 'and' || node.t === 'or') node.items.forEach((x) => collectHits(x, positive, hits, nameHits))
  else if (node.t === 'not') collectHits(node.item, !positive, hits, nameHits)
  else if (!positive) return
  else if (node.t === 'text') hits.push(node.match), nameHits.push(node.match)
  else if (node.t === 'tag') hits.push((s) => node.re.test(s))
  else if (node.t === 'op') {
    const inName = node.op === 'file' || node.op === 'match-case' || node.op === 'ignore-case'
    collectHits(node.item, true, node.op === 'file' || node.op === 'path' ? [] : hits, inName ? nameHits : [])
  }
}

const OP_LABEL: Record<Op, string> = {
  file: tx('В имени файла'),
  path: tx('В пути к файлу'),
  content: tx('В тексте'),
  tag: tx('Тег'),
  line: tx('В одной строке'),
  block: tx('В одном блоке (абзаце)'),
  section: tx('В одном разделе (до следующего заголовка)'),
  task: tx('В задаче'),
  'task-todo': tx('В невыполненной задаче'),
  'task-done': tx('В выполненной задаче'),
  'match-case': tx('С учётом регистра'),
  'ignore-case': tx('Без учёта регистра'),
}

function describe(node: Node, depth: number, scoped: boolean, out: string[]) {
  const pad = '  '.repeat(depth)
  switch (node.t) {
    case 'and':
    case 'or':
      out.push(pad + (node.t === 'and' ? tx('Все условия:') : tx('Любое из условий:')))
      node.items.forEach((x) => describe(x, depth + 1, scoped, out))
      return
    case 'not':
      out.push(pad + tx('Исключить:'))
      describe(node.item, depth + 1, scoped, out)
      return
    case 'op':
      out.push(pad + OP_LABEL[node.op] + ':')
      describe(node.item, depth + 1, scoped || (node.op !== 'match-case' && node.op !== 'ignore-case'), out)
      return
    case 'tag':
      out.push(tx("{0}Тег #{1} (и вложенные в него)", pad, node.tag))
      return
    case 'prop':
      out.push(pad + describeProperty(node.raw.slice(1, node.raw.endsWith(']') ? -1 : undefined)))
      return
    case 'text': {
      const where = scoped ? '' : tx(' в тексте или пути файла')
      const raw = node.raw
      if (/^\/.+\/[gimsuy]*$/.test(raw)) out.push(tx("{0}Регулярное выражение {1}{2}", pad, raw, where))
      else if (raw.startsWith('"')) out.push(tx("{0}Фраза «{1}»{2}", pad, unquote(raw), where))
      else out.push(tx("{0}Текст «{1}»{2}", pad, raw, where))
    }
  }
}

function describeProperty(inner: string): string {
  const { key, value } = splitProperty(inner)
  if (value === null) return tx("Есть свойство «{0}»", key)
  if (value === 'null') return tx("Свойство «{0}» пустое", key)
  const cmp = COMPARISON.exec(value)
  if (cmp) return tx("Свойство «{0}» {1} {2}", key, { '<': 'меньше', '<=': 'не больше', '>': 'больше', '>=': 'не меньше', '=': 'равно' }[cmp[1]], cmp[2])
  return tx("Свойство «{0}» содержит {1}", key, value.split(/\s+OR\s+/).map((v) => `«${v}»`).join(' или '))
}

const unquote = (raw: string) => (raw.length > 1 && raw.endsWith('"') ? raw.slice(1, -1) : raw.slice(1)).replace(/\\"/g, '"')
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/** Lower-cased (unless `cs`) and without diacritics; й keeps its breve (it is a letter of its own in Russian). */
export function fold(s: string, cs = false): string {
  const t = cs ? s : s.toLowerCase()
  if (!/[^\x00-\x7f]/.test(t)) return t
  return t
    .normalize('NFD')
    .replace(/\p{M}/gu, (m: string, i: number, all: string) => (m === '\u0306' && /[иИ]/.test(all[i - 1]) ? m : ''))
    .normalize('NFC')
}

function matcher(value: string, cs: boolean): Match {
  const re = /^\/((?:\\.|[^/])+)\/([gimsuy]*)$/.exec(value)
  if (re) {
    try {
      const regex = new RegExp(re[1], re[2].replace('g', ''))
      return (s) => regex.test(s)
    } catch {
      // not a valid regex: search for the text as typed
    }
  }
  const literal = fold(value.startsWith('"') ? unquote(value) : value, cs)
  return (s) => fold(s, cs).includes(literal)
}

const COMPARISON = /^(<=|>=|<|>|=)\s*(.+)$/

function splitProperty(inner: string) {
  const colon = inner.indexOf(':')
  return { key: (colon < 0 ? inner : inner.slice(0, colon)).trim(), value: colon < 0 ? null : inner.slice(colon + 1).trim() }
}

function property(inner: string): (props: Record<string, unknown>) => boolean {
  const { key, value } = splitProperty(inner)
  const cmp = value ? COMPARISON.exec(value) : null
  const alternatives = (value ?? '').split(/\s+OR\s+/).map((v) => fold(v))
  return (props) => {
    if (!(key in props)) return false
    const actual = props[key]
    if (value === null) return true
    if (value === 'null') return actual === null || actual === '' || (Array.isArray(actual) && !actual.length)
    if (cmp) return (Array.isArray(actual) ? actual : [actual]).some((v) => compare(v, cmp[1], cmp[2].trim()))
    const text = fold(Array.isArray(actual) ? actual.join(' ') : String(actual))
    return alternatives.some((v) => text.includes(v))
  }
}

/** Numbers compare as numbers, anything else (dates as YYYY-MM-DD…) as text. */
function compare(actual: unknown, op: string, wanted: string): boolean {
  if (actual === null || actual === undefined || actual === '' || typeof actual === 'object') return false
  const a = Number(actual)
  const b = Number(wanted)
  const numeric = typeof actual !== 'boolean' && String(actual).trim() !== '' && !Number.isNaN(a) && !Number.isNaN(b)
  const s = String(actual)
  const d = numeric ? a - b : s < wanted ? -1 : s > wanted ? 1 : 0
  return op === '<' ? d < 0 : op === '<=' ? d <= 0 : op === '>' ? d > 0 : op === '>=' ? d >= 0 : d === 0
}

export type SortMode = 'relevance' | 'name' | 'name-desc' | 'mtime' | 'mtime-asc' | 'ctime' | 'ctime-asc'
export const SORT_LABELS: Record<SortMode, string> = {
  relevance: tx('По релевантности'),
  name: tx('По имени (А → Я)'),
  'name-desc': tx('По имени (Я → А)'),
  mtime: tx('Изменённые: новые сверху'),
  'mtime-asc': tx('Изменённые: старые сверху'),
  ctime: tx('Созданные: новые сверху'),
  'ctime-asc': tx('Созданные: старые сверху'),
}

/** Sorted copy; `stats` are file times by path (missing ones count as 0). */
export function sortResults<T extends { path: string; score: number }>(list: T[], mode: SortMode, stats: Record<string, { ctime: number; mtime: number }> = {}): T[] {
  const name = (r: T) => r.path.split('/').pop()!
  const time = (r: T, k: 'ctime' | 'mtime') => stats[r.path]?.[k] ?? 0
  const by: Record<SortMode, (a: T, b: T) => number> = {
    relevance: (a, b) => b.score - a.score,
    name: (a, b) => name(a).localeCompare(name(b)),
    'name-desc': (a, b) => name(b).localeCompare(name(a)),
    mtime: (a, b) => time(b, 'mtime') - time(a, 'mtime'),
    'mtime-asc': (a, b) => time(a, 'mtime') - time(b, 'mtime'),
    ctime: (a, b) => time(b, 'ctime') - time(a, 'ctime'),
    'ctime-asc': (a, b) => time(a, 'ctime') - time(b, 'ctime'),
  }
  return [...list].sort((a, b) => by[mode](a, b) || a.path.localeCompare(b.path))
}

/** Fuzzy score for the quick switcher and command palette: letters in order, bonus for adjacency and word starts. */
export function fuzzyScore(query: string, target: string): number | null {
  const t = target.toLowerCase()
  let score = 0
  let from = 0
  let previous = -2
  for (const ch of query.toLowerCase()) {
    if (ch === ' ') continue
    const i = t.indexOf(ch, from)
    if (i < 0) return null
    score += i === previous + 1 ? 3 : 1
    if (i === 0 || /[\s/_\-.]/.test(t[i - 1])) score += 2
    previous = i
    from = i + 1
  }
  return score - t.length * 0.01
}
