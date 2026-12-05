// The filter panel's model: a tree of All / Any / None-of groups whose leaves are expressions, some of which read
// as "property, operator, value". Converts to and from the YAML shape (string | {and|or|not: [...]}).
import type { Filter } from './base.ts'
import { tx } from '../i18n.ts'

export type Mode = 'and' | 'or' | 'not'
export type FNode = { kind: 'cond'; src: string } | { kind: 'group'; mode: Mode; items: FNode[] }
export type Group = Extract<FNode, { kind: 'group' }>

export function toTree(f: Filter | undefined): Group {
  const node = toNode(f)
  return node?.kind === 'group' ? node : { kind: 'group', mode: 'and', items: node ? [node] : [] }
}

function toNode(f: Filter | undefined): FNode | null {
  if (f == null) return null
  if (typeof f === 'string') return { kind: 'cond', src: f }
  if (typeof f !== 'object') return { kind: 'cond', src: String(f) }
  const modes = (['and', 'or', 'not'] as const).filter((m) => Array.isArray(f[m]))
  const groups: Group[] = modes.map((mode) => ({ kind: 'group', mode, items: f[mode]!.map(toNode).filter((n): n is FNode => !!n) }))
  // several keys in one object all have to hold
  return groups.length === 1 ? groups[0] : { kind: 'group', mode: 'and', items: groups }
}

/** Back to YAML; an empty tree is no filter at all. */
export function fromTree(g: Group): Filter | undefined {
  const out = fromNode(g)
  return g.items.length ? out : undefined
}
const fromNode = (n: FNode): Filter => (n.kind === 'cond' ? n.src : { [n.mode]: n.items.map(fromNode) })

/** Index path from the root group to a node. */
export type Path = number[]

export function updateAt(root: Group, path: Path, fn: (n: FNode) => FNode | null): Group {
  if (!path.length) return fn(root) as Group
  const [i, ...rest] = path
  const child = root.items[i]
  const next = rest.length ? (child.kind === 'group' ? updateAt(child, rest, fn) : child) : fn(child)
  const items = [...root.items]
  if (next) items[i] = next
  else items.splice(i, 1)
  return { ...root, items }
}

export const removeAt = (root: Group, path: Path) => updateAt(root, path, () => null)

export const appendTo = (root: Group, groupPath: Path, node: FNode) =>
  updateAt(root, groupPath, (g) => (g.kind === 'group' ? { ...g, items: [...g.items, node] } : g))

/** Drag and drop inside one group: the item at `from` goes before the item now at `to`. */
export const moveWithin = (root: Group, groupPath: Path, from: number, to: number) =>
  updateAt(root, groupPath, (g) => {
    if (g.kind !== 'group' || from === to) return g
    const items = [...g.items]
    const [item] = items.splice(from, 1)
    items.splice(from < to ? to - 1 : to, 0, item)
    return { ...g, items }
  })

// --- simple conditions ---

export type Op = '==' | '!=' | '>' | '<' | '>=' | '<=' | 'contains' | '!contains' | 'startsWith' | 'endsWith' | 'isEmpty' | '!isEmpty' | 'hasTag' | '!hasTag' | 'inFolder' | '!inFolder'
export type Cond = { property: string; op: Op; value: string }

export const OPS: { op: Op; label: string }[] = [
  { op: '==', label: tx('равно') },
  { op: '!=', label: tx('не равно') },
  { op: 'contains', label: tx('содержит') },
  { op: '!contains', label: tx('не содержит') },
  { op: 'startsWith', label: tx('начинается с') },
  { op: 'endsWith', label: tx('заканчивается на') },
  { op: 'isEmpty', label: tx('пусто') },
  { op: '!isEmpty', label: tx('не пусто') },
  { op: '>', label: '>' },
  { op: '<', label: '<' },
  { op: '>=', label: '≥' },
  { op: '<=', label: '≤' },
  { op: 'hasTag', label: tx('есть тег') },
  { op: '!hasTag', label: tx('нет тега') },
  { op: 'inFolder', label: tx('в папке') },
  { op: '!inFolder', label: tx('не в папке') },
]
/** Operators about the file itself: no property to choose. */
export const FILE_OPS = new Set<Op>(['hasTag', '!hasTag', 'inFolder', '!inFolder'])
export const NO_VALUE = new Set<Op>(['isEmpty', '!isEmpty'])

const PROP = String.raw`[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*`
const VAL = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false`
const COMPARE = new RegExp(String.raw`^(${PROP})\s*(==|!=|>=|<=|>|<)\s*(${VAL})$`, 'u')
const METHOD = new RegExp(String.raw`^(!)?(${PROP})\.(contains|startsWith|endsWith|hasTag|inFolder|isEmpty)\((${VAL})?\)$`, 'u')

/** "status == \"done\"" -> {status, ==, done}; anything else (code mode) -> null. */
export function parseCond(src: string): Cond | null {
  const s = src.trim()
  const c = COMPARE.exec(s)
  if (c) return { property: c[1], op: c[2] as Op, value: unquote(c[3]) }
  const m = METHOD.exec(s)
  if (!m) return null
  const [, not, property, fn, val] = m
  const op = `${not ? '!' : ''}${fn}` as Op
  if (!OPS.some((o) => o.op === op)) return null // e.g. !startsWith: fine as code
  if (FILE_OPS.has(op) !== (property === 'file')) return null
  if (NO_VALUE.has(op) !== (val === undefined)) return null
  return { property, op, value: val === undefined ? '' : unquote(val) }
}

export function buildCond({ property, op, value }: Cond): string {
  const v = /^-?\d+(\.\d+)?$|^(true|false)$/.test(value.trim()) ? value.trim() : JSON.stringify(value)
  const not = op.startsWith('!') && op !== '!=' ? '!' : ''
  const fn = op.replace(/^!(?!=)/, '')
  if (FILE_OPS.has(op)) return `${not}file.${fn}(${JSON.stringify(value)})`
  if (NO_VALUE.has(op)) return `${not}${property}.isEmpty()`
  if (['contains', 'startsWith', 'endsWith'].includes(fn)) return `${not}${property}.${fn}(${JSON.stringify(value)})`
  return `${property} ${op} ${v}`
}

const unquote = (v: string) => (/^["']/.test(v) ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v)
