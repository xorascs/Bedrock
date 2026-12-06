// Pure parts of the Obsidian plugin API (tested): a note's metadata cache and the fuzzy / simple search matchers.
import { headings } from './links'
import { frontmatterProps, readFrontmatter } from './properties'

type Pos = { line: number; col: number; offset: number }
type Loc = { start: Pos; end: Pos }
export type CachedMetadata = {
  frontmatter?: Record<string, any>
  frontmatterPosition?: Loc
  headings?: { heading: string; level: number; position: Loc }[]
  links?: { link: string; original: string; displayText?: string; position: Loc }[]
  embeds?: { link: string; original: string; displayText?: string; position: Loc }[]
  tags?: { tag: string; position: Loc }[]
  listItems?: { position: Loc; parent: number; task?: string }[]
  blocks?: Record<string, { id: string; position: Loc }>
}

/** Links, embeds, tags, headings, list items and blocks of a note, with positions (lines are 0-based, as in Obsidian). */
export function computeMetadata(text: string): CachedMetadata {
  const lines = text.split('\n')
  const starts: number[] = []
  let at = 0
  for (const l of lines) {
    starts.push(at)
    at += l.length + 1
  }
  const pos = (line: number, col: number): Pos => ({ line, col, offset: starts[line] + col })
  const loc = (line: number, from: number, to: number): Loc => ({ start: pos(line, from), end: pos(line, to) })
  const out: CachedMetadata = { links: [], embeds: [], tags: [], listItems: [], blocks: {} }
  const fm = readFrontmatter(text)
  let first = 0
  if (fm) {
    out.frontmatter = frontmatterProps(text)
    first = text.slice(0, fm.end).split('\n').length - (text.slice(0, fm.end).endsWith('\n') ? 1 : 0)
    out.frontmatterPosition = { start: pos(0, 0), end: pos(first - 1, lines[first - 1]?.length ?? 0) }
  }
  out.headings = headings(text).map((h) => ({ heading: h.text, level: h.level, position: loc(h.line, 0, lines[h.line].length) }))
  let fence: string | null = null
  const stack: { indent: number; line: number }[] = []
  let listStart = -1
  for (let i = first; i < lines.length; i++) {
    const line = lines[i]
    const f = /^\s*(```|~~~)/.exec(line)?.[1]
    if (f) fence = fence === f ? null : (fence ?? f)
    if (fence || f) continue
    for (const m of line.matchAll(/(!?)\[\[([^\]\n]+?)\]\]/g)) {
      const [target, alias] = m[2].split('|')
      const ref = { link: target.trim(), original: m[0], displayText: (alias ?? target).trim(), position: loc(i, m.index!, m.index! + m[0].length) }
      ;(m[1] ? out.embeds! : out.links!).push(ref)
    }
    for (const m of line.matchAll(/(!?)\[([^\]\n]*)\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][\w+.-]*:/i.test(m[3])) continue
      const target = decodeURIComponent(m[3]).replace(/\.md$/i, '')
      ;(m[1] ? out.embeds! : out.links!).push({ link: target, original: m[0], displayText: m[2], position: loc(i, m.index!, m.index! + m[0].length) })
    }
    for (const m of line.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length)).matchAll(/(^|\s)(#[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu)) {
      const from = m.index! + m[1].length
      out.tags!.push({ tag: m[2], position: loc(i, from, from + m[2].length) })
    }
    const block = /\s\^([\w-]+)\s*$/.exec(line)
    if (block) out.blocks![block[1]] = { id: block[1], position: loc(i, 0, line.length) }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(?:\[(.)\]\s)?/.exec(line)
    if (item) {
      const indent = item[1].length
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
      if (!stack.length && listStart < 0) listStart = i
      out.listItems!.push({ position: loc(i, 0, line.length), parent: stack.length ? stack[stack.length - 1].line : -listStart, ...(item[3] !== undefined ? { task: item[3] } : {}) })
      stack.push({ indent, line: i })
    } else if (!line.trim()) {
      stack.length = 0
      listStart = -1
    }
  }
  for (const t of out.frontmatter ? tagsOf(out.frontmatter) : []) out.tags!.push({ tag: `#${t}`, position: loc(0, 0, 0) })
  return out
}
export const tagsOf = (fm: Record<string, any>): string[] => {
  const raw = fm.tags ?? fm.tag
  return (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : []).map((t) => String(t).replace(/^#/, '')).filter(Boolean)
}


export type SearchResult = { score: number; matches: [number, number][] }
/** Letters of the query in order, closer together and earlier scoring higher. */
export function prepareFuzzySearch(query: string): (text: string) => SearchResult | null {
  const q = query.toLowerCase().replace(/\s+/g, '')
  return (text) => {
    const t = text.toLowerCase()
    const matches: [number, number][] = []
    let at = 0
    let score = 0
    for (const ch of q) {
      const i = t.indexOf(ch, at)
      if (i < 0) return null
      score -= i - at
      if (matches.length && matches[matches.length - 1][1] === i) matches[matches.length - 1][1] = i + 1
      else matches.push([i, i + 1])
      at = i + 1
    }
    return { score: score - matches.length, matches }
  }
}
export function prepareSimpleSearch(query: string): (text: string) => SearchResult | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return (text) => {
    const t = text.toLowerCase()
    const matches: [number, number][] = []
    for (const w of words) {
      const i = t.indexOf(w)
      if (i < 0) return null
      matches.push([i, i + w.length])
    }
    return { score: -matches.reduce((s, m) => s + m[0], 0), matches }
  }
}
