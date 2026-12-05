// Links between notes: [[wikilinks]], ![[embeds]] and [text](relative.md).

export type Note = { id: string; path: string }

const WIKILINK = /!?\[\[([^\]\n]+?)\]\]/g
const MD_LINK = /\]\(([^)\s]+\.md)(?:#[^)]*)?\)/g

/** Link targets as written (heading/block and alias stripped), e.g. "Folder/Note". */
export function linkTargets(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(WIKILINK)) out.push(stripTarget(m[1]))
  for (const m of text.matchAll(MD_LINK)) {
    try {
      out.push(decodeURIComponent(m[1]).replace(/\.md$/, ''))
    } catch {
      // malformed %-escape: not a link we can follow
    }
  }
  return out.filter(Boolean)
}

/** "Note#Heading|Alias" -> "Note". */
export function stripTarget(raw: string): string {
  return raw.split('|')[0].split('#')[0].split('^')[0].trim()
}

const noteName = (path: string) => path.replace(/\.md$/, '').split('/').pop()!

/** Obsidian's resolution: full path from the vault root, otherwise the note name (case-insensitive). */
export function resolveLink(target: string, notes: Note[]): Note | undefined {
  const t = target.replace(/\.md$/, '').toLowerCase()
  return (
    notes.find((n) => n.path.replace(/\.md$/, '').toLowerCase() === t) ??
    notes.find((n) => noteName(n.path).toLowerCase() === t.split('/').pop())
  )
}

export function displayName(path: string) {
  return noteName(path)
}

const WIKILINK_PARTS = /(!?)\[\[([^\]|#^\n]+)([#^][^\]|\n]*)?(\|[^\]\n]*)?\]\]/g
const MD_LINK_PARTS = /(\]\()([^)\s]+?\.md)(#[^)\s]*)?(\))/g

/**
 * Rewrites the links in `text` that point at a renamed note, keeping headings, block refs and aliases.
 * `pointsHere` answers for a link target as written; `newTarget` is what a wikilink should say now.
 */
export function relink(text: string, pointsHere: (target: string) => boolean, newTarget: string, newPath: string): string {
  return text
    .replace(WIKILINK_PARTS, (m, bang: string, target: string, sub = '', alias = '') =>
      pointsHere(target.trim()) ? `${bang}[[${newTarget}${sub}${alias}]]` : m,
    )
    .replace(MD_LINK_PARTS, (m, open: string, href: string, sub = '', close: string) => {
      try {
        return pointsHere(decodeURIComponent(href).replace(/\.md$/, '')) ? `${open}${encodeURI(newPath)}${sub}${close}` : m
      } catch {
        return m
      }
    })
}

/** Line numbers (0-based) whose links point at `id`. */
export function linkingLines(text: string, id: string, notes: Note[]): number[] {
  const out: number[] = []
  text.split('\n').forEach((line, i) => {
    if (linkTargets(line).some((t) => resolveLink(t, notes)?.id === id)) out.push(i)
  })
  return out
}

/** `names` as one regex alternative, longest first (so an alias containing the name wins). */
const anyOf = (names: string[]) =>
  [...names].filter(Boolean).sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')

/** Lines that mention `name` (or one of the note's aliases) as plain text (not inside a link). */
export function mentionLines(text: string, name: string | string[]): number[] {
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])(?:${anyOf([name].flat())})(?=$|[^\\p{L}\\p{N}])`, 'iu')
  const out: number[] = []
  text.split('\n').forEach((line, i) => {
    if (word.test(line.replace(/!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)/g, ' '))) out.push(i)
  })
  return out
}

/** Turns the first plain mention of `name` (or of an alias) on a line into a link to `name`. */
export function linkMention(line: string, name: string, aliases: string[] = []): string {
  const word = new RegExp(`(^|[^\\p{L}\\p{N}\\[])(${anyOf([name, ...aliases])})(?=$|[^\\p{L}\\p{N}\\]])`, 'iu')
  return line.replace(word, (_m, before: string, found: string) => `${before}[[${found === name ? name : `${name}|${found}`}]]`)
}

/** Heading text without Markdown: [[a|b]] -> b, [t](u) -> t, **x** -> x. */
function plain(text: string): string {
  return text
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|==|`)(.+?)\1/g, '$2')
}

/**
 * The part of a note an embed or preview shows: "#Heading" -> that heading's section, "^id" -> the block with that id,
 * nothing -> the whole text.
 */
export function extractSection(text: string, sub: string): string | null {
  if (!sub) return text
  const lines = text.split('\n')
  if (sub.startsWith('^')) {
    const id = sub.slice(1)
    const i = lines.findIndex((l) => new RegExp(`\\s\\^${id.replace(/[^\w-]/g, '')}\\s*$`).test(l) || l.trim() === `^${id}`)
    if (i < 0) return null
    if (lines[i].trim() === `^${id}`) {
      // A standalone id names the list, quote or table just above it (after a blank line).
      let end = i
      while (end > 0 && !lines[end - 1].trim()) end--
      const kind = (l: string) => (/^\s*([-*+]|\d+[.)])\s|^\s+\S/.test(l) ? 'list' : l.startsWith('>') ? 'quote' : l.startsWith('|') ? 'table' : l.trim() ? 'text' : '')
      const k = kind(lines[end - 1] ?? '')
      let start = end
      while (start > 0 && kind(lines[start - 1]) === k) start--
      return lines.slice(start, end).join('\n')
    }
    return lines[i].replace(/\s\^[\w-]+\s*$/, '')
  }
  const wanted = sub.replace(/^#+/, '').split('#').pop()!.trim().toLowerCase()
  const all = headings(text)
  const h = all.find((x) => x.text.toLowerCase() === wanted)
  if (!h) return null
  const next = all.find((x) => x.line > h.line && x.level <= h.level)
  return lines.slice(h.line, next ? next.line : lines.length).join('\n').trimEnd()
}

export type Heading = { level: number; text: string; line: number }

/** Headings outside code blocks, for the outline. */
export function headings(text: string): Heading[] {
  const out: Heading[] = []
  let fence = false
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) out.push({ level: m[1].length, text: plain(m[2]), line: i })
  })
  return out
}

export type GraphNode = { id: string; name: string; kind: 'note' | 'unresolved' | 'tag'; path?: string; degree: number }
export type GraphLink = { source: string; target: string }
export type GraphFilter = { search: string; tags: boolean; existingOnly: boolean; orphans: boolean }

/** Notes and their links, as Obsidian's graph shows them. `local` limits it to `depth` steps around one note. */
export function buildGraph(
  notes: (Note & { text: string; tags: string[] })[],
  filter: GraphFilter,
  local?: { id: string; depth: number },
): { nodes: GraphNode[]; links: GraphLink[] } {
  const search = filter.search.trim().toLowerCase()
  const shown = notes.filter((n) => !search || n.path.toLowerCase().includes(search) || n.id === local?.id)
  const nodes = new Map<string, GraphNode>()
  const links = new Map<string, GraphLink>()
  const connect = (a: string, b: string) => {
    if (a !== b) links.set(`${a}→${b}`, { source: a, target: b })
  }
  for (const n of shown) nodes.set(n.id, { id: n.id, name: displayName(n.path), kind: 'note', path: n.path, degree: 0 })
  for (const n of shown) {
    for (const target of linkTargets(n.text)) {
      if (/\.[a-z0-9]{2,4}$/i.test(target) && !/\.md$/i.test(target)) continue // attachments are not graph nodes
      const hit = resolveLink(target, notes)
      if (hit && nodes.has(hit.id)) connect(n.id, hit.id)
      else if (!hit && !filter.existingOnly) {
        const id = `unresolved:${target.toLowerCase()}`
        if (!nodes.has(id)) nodes.set(id, { id, name: target.split('/').pop()!, kind: 'unresolved', path: target, degree: 0 })
        connect(n.id, id)
      }
    }
    if (filter.tags) {
      for (const tag of new Set([...n.tags, ...inlineTags(n.text)])) {
        const id = `tag:${tag.toLowerCase()}`
        if (!nodes.has(id)) nodes.set(id, { id, name: `#${tag}`, kind: 'tag', degree: 0 })
        connect(n.id, id)
      }
    }
  }
  for (const l of links.values()) {
    nodes.get(l.source)!.degree++
    nodes.get(l.target)!.degree++
  }

  let keep = [...nodes.values()].filter((n) => filter.orphans || n.degree > 0 || n.id === local?.id)
  if (local) {
    const near = new Set([local.id])
    for (let step = 0; step < local.depth; step++) {
      for (const l of links.values()) {
        if (near.has(l.source)) near.add(l.target)
        else if (near.has(l.target)) near.add(l.source)
      }
    }
    keep = keep.filter((n) => near.has(n.id))
  }
  const ids = new Set(keep.map((n) => n.id))
  return { nodes: keep, links: [...links.values()].filter((l) => ids.has(l.source) && ids.has(l.target)) }
}

/** Tags written inline (#tag, nested #a/b) — not in code; frontmatter tags are read by the caller. */
export function inlineTags(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '')
  return [...withoutCode.matchAll(/(?:^|\s)#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu)].map((m) => m[1])
}
