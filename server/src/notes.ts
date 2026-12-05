// Small readers of note text shared by the public site, the REST API and MCP. Pure functions: tested in Node.

const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/

export function splitFrontmatter(text: string): { props: Record<string, unknown>; body: string } {
  const m = FRONTMATTER.exec(text)
  return m ? { props: parseYaml(m[1] ?? ''), body: text.slice(m[0].length) } : { props: {}, body: text }
}

const scalar = (raw: string): unknown => {
  const s = raw.trim()
  if (/^(['"]).*\1$/.test(s)) return s.slice(1, -1)
  if (s === 'true' || s === 'false') return s === 'true'
  if (s === '' || s === 'null' || s === '~') return null
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s)
  return s
}

/**
 * The flat YAML Obsidian writes for properties: `key: value`, `key: [a, b]` and `- item` lists.
 * shortcut: nested maps, multi-line strings and anchors are not understood (read as text or skipped); use the `yaml`
 * package here if notes need them on the server.
 */
export function parseYaml(yaml: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let list: unknown[] | null = null
  for (const line of yaml.split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && list) {
      list.push(scalar(item[1]))
      continue
    }
    const m = /^([^\s:#-][^:]*):(?:\s+(.*))?$/.exec(line)
    if (!m) continue
    const raw = (m[2] ?? '').trim()
    list = raw ? null : []
    out[m[1].trim()] = list ?? (raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1).split(',').map(scalar).filter((v) => v !== null) : scalar(raw))
  }
  for (const [k, v] of Object.entries(out)) if (Array.isArray(v) && !v.length) out[k] = null
  return out
}

export type WikiLink = { embed: boolean; target: string; sub: string; alias: string }

/** `[[target#sub|alias]]` and `![[...]]` in the text. */
export function wikiLinks(text: string): WikiLink[] {
  return [...text.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)].map((m) => parseWikiLink(m[2], m[1] === '!'))
}

export function parseWikiLink(raw: string, embed: boolean): WikiLink {
  const bar = raw.indexOf('|')
  const ref = bar < 0 ? raw : raw.slice(0, bar)
  const hash = ref.indexOf('#')
  return { embed, target: (hash < 0 ? ref : ref.slice(0, hash)).trim(), sub: hash < 0 ? '' : ref.slice(hash + 1).trim(), alias: bar < 0 ? '' : raw.slice(bar + 1).trim() }
}

/** Targets of `[text](path)` and `![alt](path)` that point inside the vault. */
export function markdownLinks(text: string): { embed: boolean; target: string }[] {
  const out: { embed: boolean; target: string }[] = []
  for (const m of text.matchAll(/(!?)\[[^\]\n]*\]\(<?([^)\s>]+)>?\)/g)) {
    if (/^[a-z][\w+.-]*:/i.test(m[2]) || m[2].startsWith('#')) continue
    try {
      out.push({ embed: m[1] === '!', target: decodeURIComponent(m[2].split('#')[0]) })
    } catch {}
  }
  return out
}

/** Finds the file a link points to, as Obsidian does: the full path, else the shortest path with that file name. */
export function linkResolver(paths: Iterable<string>): (target: string) => string | undefined {
  const exact = new Map<string, string>()
  const byName = new Map<string, string>()
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    const lower = path.toLowerCase()
    const keys = lower.endsWith('.md') ? [lower, lower.slice(0, -3)] : [lower]
    for (const k of keys) {
      if (!exact.has(k)) exact.set(k, path)
      const name = k.slice(k.lastIndexOf('/') + 1)
      if (!byName.has(name)) byName.set(name, path)
    }
  }
  return (target) => {
    const t = target.trim().replace(/^\.?\/+/, '').toLowerCase()
    return exact.get(t) ?? (t.includes('/') ? undefined : byName.get(t))
  }
}

/** Every link target of a note, resolved (for backlinks). */
export function outgoing(text: string, resolve: (t: string) => string | undefined): Set<string> {
  const out = new Set<string>()
  for (const l of [...wikiLinks(text), ...markdownLinks(text)]) {
    const p = l.target && resolve(l.target)
    if (p) out.add(p)
  }
  return out
}

const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')

/** Tags of a note (frontmatter `tags` and inline #tags), without '#'. */
export function noteTags(text: string): string[] {
  const { props, body } = splitFrontmatter(text)
  const fm = props.tags ?? props.tag
  const tags = (Array.isArray(fm) ? fm : fm ? [fm] : []).map((t) => String(t).replace(/^#/, ''))
  for (const m of withoutCode(body).matchAll(/(?<![^\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) tags.push(m[1])
  return [...new Set(tags)]
}

/** Paths people and agents may create: no empty parts, no dot files, none of the characters Obsidian forbids. */
export function pathError(path: string): string | null {
  if (!path || path.length > 1024) return 'Путь пустой или слишком длинный'
  if (path.split('/').some((p) => !p.trim() || p.startsWith('.') || /[\\:*?"<>|#^[\]]/.test(p))) {
    return 'Недопустимое имя: без пустых частей, точки в начале и символов \\ : * ? " < > | # ^ [ ]'
  }
  return null
}

export type Hit = { path: string; lines: string[] }

/** Notes containing every word of `query` (in the text or the path), with up to 3 matching lines each. */
export function search(notes: Iterable<{ path: string; text: string }>, query: string, limit = 50): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const hits: Hit[] = []
  for (const { path, text } of notes) {
    const lower = text.toLowerCase()
    const name = path.toLowerCase()
    if (!words.every((w) => lower.includes(w) || name.includes(w))) continue
    const lines = text.split('\n').filter((l) => words.some((w) => l.toLowerCase().includes(w))).slice(0, 3).map((l) => l.trim().slice(0, 200))
    hits.push({ path, lines })
    if (hits.length >= limit) break
  }
  return hits
}

const two = (n: number) => String(n).padStart(2, '0')

/** Moment-style date format (the tokens Obsidian's daily notes use); `date` is read in UTC. */
export function formatDate(date: Date, format: string): string {
  const name = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('ru-RU', { ...o, timeZone: 'UTC' }).format(date)
  const tokens: Record<string, () => string> = {
    YYYY: () => String(date.getUTCFullYear()),
    YY: () => String(date.getUTCFullYear()).slice(-2),
    MMMM: () => new Intl.DateTimeFormat('ru-RU', { month: 'long', day: 'numeric', timeZone: 'UTC' }).formatToParts(date).find((p) => p.type === 'month')!.value,
    MMM: () => name({ month: 'short' }).replace('.', ''),
    MM: () => two(date.getUTCMonth() + 1),
    M: () => String(date.getUTCMonth() + 1),
    DD: () => two(date.getUTCDate()),
    D: () => String(date.getUTCDate()),
    dddd: () => name({ weekday: 'long' }),
    ddd: () => name({ weekday: 'short' }),
    HH: () => two(date.getUTCHours()),
    H: () => String(date.getUTCHours()),
    mm: () => two(date.getUTCMinutes()),
    ss: () => two(date.getUTCSeconds()),
  }
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|mm|ss/g, (token, literal) => (literal !== undefined ? literal : tokens[token]()))
}

/** Wall-clock time in `tz` as a Date whose UTC fields hold it (unknown zone: UTC). */
export function zonedNow(tz: string, now = new Date()): Date {
  try {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, Number(x.value)]))
    return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second))
  } catch {
    return now
  }
}

/** JSON with sorted keys, one per line: the same settings always give the same text, and a line diff shows what changed. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v
  return JSON.stringify(sort(value), null, 2)
}
