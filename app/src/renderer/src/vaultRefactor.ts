// Vault-wide tag and property renames as pure text functions; the views apply them note by note with vault.replaceText
// (normal collaborative edits). Also the tag tree and the property list with types.
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { readFrontmatter, withFrontmatter, YAML_STYLE } from './properties.ts'
import { tx } from './i18n.ts'

const TAG_IN_TEXT = /(```[\s\S]*?```|`[^`\n]*`)|(^|\s)#([\p{L}\p{N}_\-/]+)/gu

/** `#from` and its nested tags (`#from/x`) become `#to`, `#to/x` — inline and in the frontmatter `tags` list. */
export function renameTag(text: string, from: string, to: string): string {
  const old = from.replace(/^#/, '').toLowerCase()
  const next = to.replace(/^#/, '')
  const map = (tag: string) => {
    const lower = tag.toLowerCase()
    return lower === old ? next : lower.startsWith(`${old}/`) ? next + tag.slice(old.length) : null
  }
  const mapRaw = (raw: string) => {
    const m = map(raw.replace(/^#/, ''))
    return m === null ? raw : (raw.startsWith('#') ? '#' : '') + m
  }
  const fm = readFrontmatter(text)
  let head = fm ? text.slice(0, fm.end) : ''
  if (fm) {
    const doc = parseDocument(fm.yaml)
    let changed = false
    if (!doc.errors.length && isMap(doc.contents)) {
      for (const pair of doc.contents.items) {
        if (!isScalar(pair.key) || !/^tags?$/i.test(String(pair.key.value))) continue
        const v = pair.value
        if (isSeq(v)) {
          const seen = new Set<string>()
          v.items = v.items.filter((item) => {
            if (!isScalar(item)) return true
            const renamed = mapRaw(String(item.value))
            if (renamed !== String(item.value)) {
              item.value = renamed
              changed = true
            }
            const key = renamed.replace(/^#/, '').toLowerCase()
            if (!seen.has(key)) {
              seen.add(key)
              return true
            }
            changed = true // renamed onto a tag the note already had
            return false
          })
        } else if (isScalar(v) && typeof v.value === 'string') {
          const renamed = v.value.replace(/#?[^\s,]+/g, mapRaw)
          if (renamed !== v.value) {
            v.value = renamed
            changed = true
          }
        }
      }
    }
    if (changed) head = withFrontmatter('', doc.toString(YAML_STYLE))
  }
  const body = text.slice(fm?.end ?? 0).replace(TAG_IN_TEXT, (m, code: string | undefined, pre: string, tag: string) => {
    if (code) return m
    const renamed = map(tag)
    return renamed === null ? m : `${pre}#${renamed}`
  })
  return head + body
}

/** The new name of `tag` dropped onto `parent` ('' = top level): its last part goes under the parent. */
export function nestTag(tag: string, parent: string): string | null {
  const name = tag.split('/').pop()!
  const lower = tag.toLowerCase()
  const p = parent.toLowerCase()
  if (p === lower || p.startsWith(`${lower}/`)) return null // onto itself or its own child
  return parent ? `${parent}/${name}` : name
}

export type TagNode = { name: string; tag: string; count: number; children: TagNode[] }

/** Nested tags (#a/b under #a); a count is the number of notes with the tag or one nested in it. Case is ignored. */
export function tagTree(notes: string[][]): TagNode[] {
  const root: TagNode = { name: '', tag: '', count: 0, children: [] }
  for (const tags of notes) {
    const seen = new Set<TagNode>()
    for (const tag of tags) {
      let node = root
      for (const part of tag.split('/').filter(Boolean)) {
        const path = node.tag ? `${node.tag}/${part}` : part
        let child = node.children.find((c) => c.tag.toLowerCase() === path.toLowerCase())
        if (!child) node.children.push((child = { name: part, tag: path, count: 0, children: [] }))
        seen.add(child)
        node = child
      }
    }
    for (const n of seen) n.count++
  }
  return root.children
}

export function sortTagTree(nodes: TagNode[], by: 'name' | 'count'): TagNode[] {
  return [...nodes]
    .sort((a, b) => (by === 'count' ? b.count - a.count : 0) || a.name.localeCompare(b.name))
    .map((n) => ({ ...n, children: sortTagTree(n.children, by) }))
}

/** The note with property `from` renamed to `to` (value and position kept). Unchanged when `to` is already there. */
export function renameProperty(text: string, from: string, to: string): string {
  const fm = readFrontmatter(text)
  if (!fm || from === to) return text
  const doc = parseDocument(fm.yaml)
  if (doc.errors.length || !isMap(doc.contents)) return text
  const keys = doc.contents.items.map((p) => (isScalar(p.key) ? String(p.key.value) : ''))
  const i = keys.indexOf(from)
  if (i < 0 || keys.includes(to)) return text
  const key = doc.contents.items[i].key
  if (isScalar(key)) key.value = to
  return withFrontmatter(text, doc.toString(YAML_STYLE))
}

/** The note with property `name` removed from frontmatter. */
export function deleteProperty(text: string, name: string): string {
  const fm = readFrontmatter(text)
  if (!fm) return text
  const doc = parseDocument(fm.yaml)
  if (doc.errors.length || !isMap(doc.contents) || !doc.has(name)) return text
  doc.delete(name)
  return withFrontmatter(text, doc.contents.items.length ? doc.toString(YAML_STYLE) : '')
}

export type PropertyType = 'text' | 'list' | 'number' | 'checkbox' | 'date' | 'datetime' | 'tags'
export const PROPERTY_TYPES: Record<PropertyType, string> = {
  text: tx('Текст'),
  list: tx('Список'),
  number: tx('Число'),
  checkbox: tx('Флажок'),
  date: tx('Дата'),
  datetime: tx('Дата и время'),
  tags: tx('Теги'),
}

export function guessType(key: string, value: unknown): PropertyType {
  if (key === 'tags') return 'tags'
  if (key === 'aliases' || key === 'cssclasses' || Array.isArray(value)) return 'list'
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return 'datetime'
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return 'date'
  return 'text'
}

export type PropertyInfo = { name: string; type: PropertyType; count: number }

/** Every property in the vault: the type set for the vault (`types`) or the one most of its values look like. */
export function vaultProperties(notes: Record<string, unknown>[], types: Record<string, string>): PropertyInfo[] {
  const seen = new Map<string, { count: number; guesses: Map<PropertyType, number> }>()
  for (const props of notes) {
    for (const [key, value] of Object.entries(props)) {
      const s = seen.get(key) ?? { count: 0, guesses: new Map() }
      s.count++
      if (value !== null && value !== '') {
        const g = guessType(key, value)
        s.guesses.set(g, (s.guesses.get(g) ?? 0) + 1)
      }
      seen.set(key, s)
    }
  }
  return [...seen].map(([name, s]) => {
    const set = types[name.toLowerCase()] ?? types[name] // the registry keeps names lower-cased
    return {
      name,
      count: s.count,
      type: (set in PROPERTY_TYPES ? set : [...s.guesses].sort((a, b) => b[1] - a[1])[0]?.[0] ?? guessType(name, null)) as PropertyType,
    }
  })
}
