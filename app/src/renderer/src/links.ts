// Links between notes: [[wikilinks]], ![[embeds]] and [text](relative.md).

export type Note = { id: string; path: string }

const WIKILINK = /!?\[\[([^\]\n]+?)\]\]/g
const MD_LINK = /\]\(([^)\s#]+)(?:#[^)]*)?\)/g

const isExternalHref = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href)

/** Link targets as written (heading/block and alias stripped), e.g. "Folder/Note". */
export function linkTargets(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(WIKILINK)) out.push(stripTarget(m[1]))
  for (const m of text.matchAll(MD_LINK)) {
    if (isExternalHref(m[1])) continue
    try {
      out.push(decodeURIComponent(m[1]).replace(/\.md$/i, ''))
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

/** "Note#H1#H2|Alias" -> { target: "Note", sub: "#H1#H2" }; "#H1" -> { target: "", sub: "#H1" }. */
export function splitTarget(raw: string): { target: string; sub: string } {
  const noAlias = raw.split('|')[0].trim()
  const idx = noAlias.search(/[#^]/)
  if (idx < 0) return { target: noAlias, sub: '' }
  return { target: noAlias.slice(0, idx).trim(), sub: noAlias.slice(idx).trim() }
}

const noteName = (path: string) => path.replace(/\.md$/, '').split('/').pop()!

function resolveRelPath(fromPath: string, rel: string): string {
  const parts = fromPath.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

/** Finds the folder note for `folder` ('A/B/' or 'A/B'): `<folder>/<FolderName>.md` or `<folder>/index.md`. */
export function findFolderNote(folder: string, notes: Note[]): Note | undefined {
  const clean = folder.replace(/^\/+|\/+$/g, '')
  if (!clean) return undefined
  const name = clean.split('/').pop()!
  const same = `${clean}/${name}.md`.toLowerCase()
  const idx = `${clean}/index.md`.toLowerCase()
  return notes.find((n) => n.path.toLowerCase() === same) ?? notes.find((n) => n.path.toLowerCase() === idx)
}

/** Obsidian's resolution: full/relative path from the vault root, folder note (`[[Folder]]`), otherwise the note name (case-insensitive). */
export function resolveLink(target: string, notes: Note[], fromPath?: string): Note | undefined {
  const clean = stripTarget(target)
  if (!clean) return undefined
  const t = clean.replace(/\.md$/i, '').toLowerCase()
  const rel = fromPath && (clean.startsWith('./') || clean.startsWith('../')) ? resolveRelPath(fromPath, clean).replace(/\.md$/i, '').toLowerCase() : null
  const short = t.split('/').pop()!
  return (
    (rel ? notes.find((n) => n.path.replace(/\.md$/i, '').toLowerCase() === rel) : undefined) ??
    notes.find((n) => n.path.replace(/\.md$/i, '').toLowerCase() === t) ??
    findFolderNote(rel ?? t, notes) ??
    notes.find((n) => noteName(n.path).toLowerCase() === short) ??
    notes.find((n) => {
      const p = n.path.toLowerCase()
      return p.endsWith('/index.md') && p.slice(0, -'/index.md'.length).split('/').pop() === short
    })
  )
}

/** resolveLink with a per-call cache: vault-wide loops resolve each distinct target once instead of scanning every file per link. */
export function linkResolver(notes: Note[]): (target: string, fromPath?: string) => Note | undefined {
  const memo = new Map<string, Note | undefined>()
  return (target, fromPath) => {
    const relative = target.startsWith('./') || target.startsWith('../')
    const key = relative ? `${fromPath ?? ''}\u0000${target}` : target
    if (!memo.has(key)) memo.set(key, resolveLink(target, notes, relative ? fromPath : undefined))
    return memo.get(key)
  }
}

export function displayName(path: string) {
  return noteName(path)
}

/** Display title of a Markdown note according to `mode`: filename, YAML `title`, first `# H1`, or `auto` (`title` → `# H1` → filename). */
export function noteDisplayTitle(path: string, text: string, mode: 'filename' | 'title' | 'h1' | 'auto' = 'filename', propsTitle?: unknown): string {
  const fallback = displayName(path)
  if (mode === 'filename' || !path.toLowerCase().endsWith('.md')) return fallback
  const yamlTitle = typeof propsTitle === 'string' ? propsTitle.trim() : ''
  if ((mode === 'title' || mode === 'auto') && yamlTitle) return yamlTitle
  if (mode === 'h1' || mode === 'auto') {
    const h1 = headings(text).find((h) => h.level === 1)?.text.trim()
    if (h1) return h1
  }
  return fallback
}

const WIKILINK_PARTS = /(!?)\[\[([^\]|#^\n]+)([#^][^\]|\n]*)?(\|[^\]\n]*)?\]\]/g
const MD_LINK_PARTS = /(\]\()([^)\s#]+)(#[^)\s]*)?(\))/g

/**
 * Rewrites the links in `text` that point at a renamed note or attachment, keeping headings, block refs and aliases.
 * `pointsHere` answers for a link target as written; `newTarget` is what a wikilink should say now.
 */
export function relink(text: string, pointsHere: (target: string) => boolean, newTarget: string, newPath: string): string {
  return text
    .replace(WIKILINK_PARTS, (m, bang: string, target: string, sub = '', alias = '') =>
      pointsHere(target.trim()) ? `${bang}[[${newTarget}${sub}${alias}]]` : m,
    )
    .replace(MD_LINK_PARTS, (m, open: string, href: string, sub = '', close: string) => {
      if (isExternalHref(href)) return m
      try {
        const decoded = decodeURIComponent(href)
        const key = /\.md$/i.test(decoded) ? decoded.replace(/\.md$/i, '') : decoded
        return pointsHere(key) ? `${open}${encodeURI(newPath)}${sub}${close}` : m
      } catch {
        return m
      }
    })
}

/** Rewrites `file.inFolder("Old")` / `file.inFolder("Old/Sub")` inside `.base` YAML when a folder is renamed or moved. */
export function relinkBaseFolder(baseYaml: string, fromFolder: string, toFolder: string): string {
  const from = fromFolder.replace(/^\/+|\/+$/g, '')
  const to = toFolder.replace(/^\/+|\/+$/g, '')
  if (!from || !to || from === to) return baseYaml
  const fromLow = from.toLowerCase()
  return baseYaml.replace(/(file\.inFolder\(\s*)(["'])([^"']*)\2(\s*\))/g, (m, pre: string, q: string, raw: string, post: string) => {
    const clean = raw.replace(/^\/+|\/+$/g, '')
    const cleanLow = clean.toLowerCase()
    if (cleanLow === fromLow) return `${pre}${q}${to}${q}${post}`
    if (cleanLow.startsWith(`${fromLow}/`)) return `${pre}${q}${to}${clean.slice(from.length)}${q}${post}`
    return m
  })
}

/** Rewrites `file.hasLink("Old")` and `link("Old")` inside `.base` YAML when a note or attachment is renamed/moved. */
export function relinkBaseLinks(baseYaml: string, pointsHere: (target: string) => boolean, newWiki: string, newPath: string): string {
  return baseYaml.replace(/((?:file\.hasLink|\blink)\(\s*)(["'])([^"']+)\2(\s*\))/g, (m, pre: string, q: string, raw: string, post: string) => {
    const wrapped = raw.startsWith('[[') && raw.endsWith(']]')
    const inner = (wrapped ? raw.slice(2, -2) : raw).trim()
    if (!inner) return m
    const hadMd = /\.md$/i.test(inner)
    const key = hadMd ? inner.replace(/\.md$/i, '') : inner
    if (!pointsHere(key)) return m
    const next = hadMd ? newPath : newWiki
    return `${pre}${q}${wrapped ? `[[${next}]]` : next}${q}${post}`
  })
}

/** Applies a `.base` relink transform only inside fenced ```` ```base ```` / `~~~base` blocks within a Markdown note. */
export function relinkMarkdownBaseBlocks(text: string, transform: (yaml: string) => string): string {
  return text.replace(/(^|\n)(`{3,}|~{3,})[ \t]*base[ \t]*\n([\s\S]*?)(\n\2[ \t]*(?=\n|$))/gi, (m, lead: string, fence: string, body: string, close: string) => {
    const next = transform(body)
    return next === body ? m : `${lead}${fence}base\n${next}${close}`
  })
}

export type RenamedHeading = {
  text: string
  oldTitle: string
  newTitle: string
  ancestorPath: string[]
  isFirstMatch: boolean
}

/** Renames the ATX heading on 0-based `line` (preserving `#` level and trailing `^block-id`), returning metadata for relinking. */
export function renameHeadingLine(text: string, line: number, nextTitle: string): RenamedHeading | null {
  const cleanNew = nextTitle.replace(/[\r\n|[\]]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleanNew) return null
  const all = headings(text)
  const idx = all.findIndex((h) => h.line === line)
  if (idx < 0) return null
  const target = all[idx]
  if (target.text.trim() === cleanNew) return null

  const stack: Heading[] = []
  for (let i = 0; i <= idx; i++) {
    const h = all[i]
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop()
    stack.push(h)
  }
  const oldLow = target.text.trim().toLowerCase()
  const isFirstMatch = !all.slice(0, idx).some((h) => h.text.trim().toLowerCase() === oldLow)

  const lines = text.split('\n')
  const rawLine = lines[line] ?? ''
  const m = /^(\s*#{1,6}\s+)(.+?)(\s+\^[\w-]+)?(\s*#*\s*)$/.exec(rawLine)
  if (!m) return null
  lines[line] = `${m[1]}${cleanNew}${m[3] ?? ''}`
  return {
    text: lines.join('\n'),
    oldTitle: target.text.trim(),
    newTitle: cleanNew,
    ancestorPath: stack.map((h) => h.text.trim()),
    isFirstMatch,
  }
}

const SAME_NOTE_WIKI_HEADING = /(!?)\[\[#([^\]|\n]+)(\|[^\]\n]*)?\]\]/g
const SAME_NOTE_MD_HEADING = /(\]\()#([^)\s]+)(\))/g

/**
 * Updates `[[Note#Old]]`, `[[Note#Parent#Old]]`, `![[Note#Old]]`, same-note `[[#Old]]`, and Markdown `[x](Note.md#Old)` links
 * after renaming a heading in a note.
 */
export function relinkHeading(
  text: string,
  opts: {
    isSameNote: boolean
    pointsHere: (target: string) => boolean
    oldTitle: string
    newTitle: string
    ancestorPath?: string[]
    isFirstMatch?: boolean
  },
): { text: string; count: number } {
  const oldLow = opts.oldTitle.trim().toLowerCase()
  const ancestorsLow = (opts.ancestorPath ?? []).slice(0, -1).map((a) => a.toLowerCase())
  const allowFlat = opts.isFirstMatch !== false
  let count = 0

  const rewriteSub = (rawSub: string, encoded: boolean): string | null => {
    let sub = rawSub
    if (encoded) {
      try {
        sub = decodeURIComponent(rawSub)
      } catch {
        return null
      }
    }
    if (!sub || sub.startsWith('^')) return null
    const parts = sub.split('#')
    let changed = false
    const nextParts = parts.map((part, i) => {
      const trimmed = part.trim()
      if (!trimmed || trimmed.startsWith('^')) return part
      if (trimmed.toLowerCase() !== oldLow) return part
      if (i === 0 && parts.length === 1 && !allowFlat) return part
      if (i > 0 && ancestorsLow.length) {
        const prefix = parts.slice(0, i).map((p) => p.trim().toLowerCase())
        if (prefix.length > ancestorsLow.length) return part
        const tail = ancestorsLow.slice(ancestorsLow.length - prefix.length)
        if (prefix.some((p, k) => p !== tail[k])) return part
      }
      changed = true
      count++
      return opts.newTitle
    })
    if (!changed) return null
    const joined = nextParts.join('#')
    return encoded ? encodeURI(joined) : joined
  }

  let out = text
    .replace(WIKILINK_PARTS, (m, bang: string, target: string, sub = '', alias = '') => {
      if (!sub.startsWith('#') || !opts.pointsHere(target.trim())) return m
      const next = rewriteSub(sub.slice(1), false)
      return next === null ? m : `${bang}[[${target}#${next}${alias}]]`
    })
    .replace(MD_LINK_PARTS, (m, open: string, href: string, sub = '', close: string) => {
      if (!sub.startsWith('#') || isExternalHref(href)) return m
      try {
        const decoded = decodeURIComponent(href)
        const key = /\.md$/i.test(decoded) ? decoded.replace(/\.md$/i, '') : decoded
        if (!opts.pointsHere(key)) return m
        const next = rewriteSub(sub.slice(1), true)
        return next === null ? m : `${open}${href}#${next}${close}`
      } catch {
        return m
      }
    })

  if (opts.isSameNote) {
    out = out
      .replace(SAME_NOTE_WIKI_HEADING, (m, bang: string, sub: string, alias = '') => {
        const next = rewriteSub(sub, false)
        return next === null ? m : `${bang}[[#${next}${alias}]]`
      })
      .replace(SAME_NOTE_MD_HEADING, (m, open: string, sub: string, close: string) => {
        const next = rewriteSub(sub, true)
        return next === null ? m : `${open}#${next}${close}`
      })
  }
  return { text: out, count }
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
export function linkMention(line: string, name: string, aliases: string[] = [], format?: (found: string) => string): string {
  const word = new RegExp(`(^|[^\\p{L}\\p{N}\\[])(${anyOf([name, ...aliases])})(?=$|[^\\p{L}\\p{N}\\]])`, 'iu')
  return line.replace(word, (_m, before: string, found: string) => `${before}${format ? format(found) : `[[${found === name ? name : `${name}|${found}`}]]`}`)
}

/** Heading text without Markdown: [[a|b]] -> b, [t](u) -> t, **x** -> x. */
function plain(text: string): string {
  return text
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|==|`)(.+?)\1/g, '$2')
}

/** Finds the heading matching a hierarchical path ("#H1#H2" -> H2 inside H1's section). */
export function findHeading(all: Heading[], lineCount: number, sub: string): { heading: Heading; end: number } | null {
  const parts = sub.replace(/^#+/, '').split('#').map((s) => s.trim().toLowerCase()).filter(Boolean)
  if (!parts.length) return null
  let from = 0
  let to = lineCount
  let minLevel = 0
  let match: Heading | null = null
  for (const part of parts) {
    const h = all.find((x) => x.line >= from && x.line < to && x.level > minLevel && x.text.toLowerCase() === part)
    if (!h) return null
    const next = all.find((x) => x.line > h.line && x.line < to && x.level <= h.level)
    match = h
    from = h.line + 1
    to = next ? next.line : to
    minLevel = h.level
  }
  return match ? { heading: match, end: to } : null
}

/** 0-based line number for "#Heading", "#H1#H2", "#^block" or "^block"; null when not found. */
export function findSubpathLine(text: string, sub: string): number | null {
  const clean = sub.replace(/^#/, '').trim()
  if (!clean) return null
  const lines = text.split('\n')
  if (clean.startsWith('^')) {
    const id = clean.slice(1).replace(/[^\w-]/g, '')
    if (!id) return null
    const i = lines.findIndex((l) => new RegExp(`\\s\\^${id}\\s*$`).test(l) || l.trim() === `^${id}`)
    return i < 0 ? null : i
  }
  return findHeading(headings(text), lines.length, sub)?.heading.line ?? null
}

/**
 * The part of a note an embed or preview shows: "#Heading" / "#H1#H2" -> that heading's section,
 * "#^id" or "^id" -> the block with that id, nothing -> the whole text.
 */
export function extractSection(text: string, sub: string): string | null {
  if (!sub) return text
  const clean = sub.replace(/^#/, '').trim()
  const lines = text.split('\n')
  if (clean.startsWith('^')) {
    const id = clean.slice(1).replace(/[^\w-]/g, '')
    if (!id) return null
    const i = lines.findIndex((l) => new RegExp(`\\s\\^${id}\\s*$`).test(l) || l.trim() === `^${id}`)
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
  const found = findHeading(headings(text), lines.length, sub)
  if (!found) return null
  return lines.slice(found.heading.line, found.end).join('\n').trimEnd()
}

export type Heading = { level: number; text: string; line: number }

/** Headings outside code blocks, for the outline. */
export function headings(text: string): Heading[] {
  const out: Heading[] = []
  let fence = false
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) out.push({ level: m[1].length, text: plain(m[2].replace(/\s+\^[\w-]+$/, '').replace(/\s+#+$/, '')).trim(), line: i })
  })
  return out
}

export type GraphNode = { id: string; name: string; kind: 'note' | 'unresolved' | 'tag'; path?: string; tags?: string[]; degree: number }
export type GraphLink = { source: string; target: string }
export type GraphFilter = { search: string; tags: boolean; existingOnly: boolean; orphans: boolean; matchNote?: (note: Note & { text: string; tags: string[] }) => boolean; titleOf?: (note: Note & { text: string; tags: string[] }) => string }
export type LocalGraphOpts = { id: string; depth: number; incoming?: boolean; outgoing?: boolean; neighborLinks?: boolean }

/** Notes and their links, as Obsidian's graph shows them. `local` limits it to `depth` steps around one note. */
export function buildGraph(
  notes: (Note & { text: string; tags: string[] })[],
  filter: GraphFilter,
  local?: LocalGraphOpts,
): { nodes: GraphNode[]; links: GraphLink[] } {
  const search = filter.search.trim().toLowerCase()
  const shown = notes.filter((n) => {
    if (n.id === local?.id) return true
    if (filter.matchNote) return filter.matchNote(n)
    return !search || n.path.toLowerCase().includes(search)
  })
  const nodes = new Map<string, GraphNode>()
  const links = new Map<string, GraphLink>()
  const connect = (a: string, b: string) => {
    if (a !== b) links.set(`${a}→${b}`, { source: a, target: b })
  }
  for (const n of shown) {
    const tags = [...new Set([...n.tags, ...inlineTags(n.text)])]
    nodes.set(n.id, { id: n.id, name: filter.titleOf ? filter.titleOf(n) : displayName(n.path), kind: 'note', path: n.path, tags, degree: 0 })
  }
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
  let keptLinks = [...links.values()]
  if (local) {
    const incoming = local.incoming !== false
    const outgoing = local.outgoing !== false
    const neighborLinks = local.neighborLinks !== false
    const dist = new Map<string, number>([[local.id, 0]])
    for (let step = 0; step < local.depth; step++) {
      const frontier = [...dist.entries()].filter(([, d]) => d === step).map(([id]) => id)
      for (const id of frontier) {
        for (const l of links.values()) {
          if (outgoing && l.source === id && !dist.has(l.target)) dist.set(l.target, step + 1)
          if (incoming && l.target === id && !dist.has(l.source)) dist.set(l.source, step + 1)
        }
      }
    }
    keep = keep.filter((n) => dist.has(n.id))
    if (!neighborLinks) {
      keptLinks = keptLinks.filter((l) => {
        const ds = dist.get(l.source)
        const dt = dist.get(l.target)
        return ds !== undefined && dt !== undefined && Math.abs(ds - dt) === 1
      })
    }
  }
  const ids = new Set(keep.map((n) => n.id))
  return { nodes: keep, links: keptLinks.filter((l) => ids.has(l.source) && ids.has(l.target)) }
}

/** Tags written inline (#tag, nested #a/b) — not in code; frontmatter tags are read by the caller. */
export function inlineTags(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '')
  return [...withoutCode.matchAll(/(?:^|\s)#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu)].map((m) => m[1])
}

/** Attachments (files with a hash) that the removed notes link to and no other document mentions by file name. */
export function orphanedAttachments(removed: { path: string; text: string }[], otherTexts: string[], files: (Note & { hash?: string })[]): string[] {
  const ids = new Set<string>()
  for (const n of removed) {
    for (const t of linkTargets(n.text)) {
      const hit = resolveLink(t, files, n.path)
      if (hit && files.find((f) => f.id === hit.id)?.hash) ids.add(hit.id)
    }
  }
  // by name, not by resolved link: a canvas card or an odd link format still keeps the file
  return [...ids].filter((id) => {
    const name = files.find((f) => f.id === id)!.path.split('/').pop()!
    return !otherTexts.some((t) => t.includes(name))
  })
}
