// Frontmatter (YAML between --- lines at the top of a note) shown and edited as a properties table.
import { Braces, Calendar, CalendarArrowUp, Clock, createElement, ExternalLink, Hash, type IconNode, List, SquareCheck, Tags, Text, X } from 'lucide'
import { isMap, isScalar, parseDocument, Scalar, stringify } from 'yaml'
import { formatDate } from './bases/expr.ts'
import { convertValue, kindFor, PROPERTY_KINDS, type PropertyKind, propertyType, setPropertyType } from './propertyTypes.ts'
import { renderSettings } from './renderSettings.ts'
import { tx } from './i18n.ts'

const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/

type PropertyHooks = {
  openLink?: (target: string) => void
  suggestions?: () => { keys: string[]; tags: string[]; values: Record<string, string[]> }
}
let hooks: PropertyHooks = {}
/** Set by the app once per vault: enables clickable [[links]] and autocomplete in every properties panel. */
export function setPropertyHooks(next: PropertyHooks) {
  hooks = next
}

/** `end` is right after the closing --- line (its newline included). */
/** Write YAML as Obsidian does: `[a, b]`, not the library's `[ a, b ]`. */
export const YAML_STYLE = { flowCollectionPadding: false, nullStr: '' } // an empty value is `key:`, as in Obsidian

export function readFrontmatter(text: string): { yaml: string; end: number } | null {
  const m = FRONTMATTER.exec(text)
  return m ? { yaml: m[1] ?? '', end: m[0].length } : null
}

/** The note text with its frontmatter replaced (removed when no property is left). */
export function withFrontmatter(text: string, yaml: string): string {
  const body = text.slice(readFrontmatter(text)?.end ?? 0)
  return yaml.trim() ? `---\n${yaml.endsWith('\n') ? yaml : yaml + '\n'}---\n${body}` : body
}

/** The note's text with one property set (or removed when `value` is null or ''). Invalid frontmatter: unchanged. */
export function setProperty(text: string, key: string, value: unknown): string {
  const doc = parseDocument(readFrontmatter(text)?.yaml ?? '')
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return text
  if (value === null || value === '') doc.delete(key)
  else doc.set(key, value)
  return withFrontmatter(text, isMap(doc.contents) && doc.contents.items.length ? doc.toString(YAML_STYLE) : '')
}

export function isValidFrontmatter(yaml: string): boolean {
  const doc = parseDocument(yaml)
  return !doc.errors.length && (!doc.contents || isMap(doc.contents))
}

/** Serializes a plain properties object (e.g. from a `.canvas`) to YAML for `renderProperties`. */
export function stringifyPropsYaml(props: Record<string, unknown>): string {
  return Object.keys(props).length ? stringify(props, YAML_STYLE) : ''
}

/** Parses YAML from `renderProperties` back into a plain properties object. */
export function parsePropsYaml(yaml: string): Record<string, unknown> {
  if (!yaml.trim()) return {}
  const doc = parseDocument(yaml)
  if (doc.errors.length || !isMap(doc.contents)) return {}
  const json = doc.toJSON()
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {}
}

/** Tags from the frontmatter `tags` property (list or single value), without '#'. */
export function frontmatterTags(text: string): string[] {
  const fm = readFrontmatter(text)
  let tags: unknown = null
  try {
    tags = fm ? parseDocument(fm.yaml).toJSON()?.tags : null
  } catch {
    return [] // e.g. a YAML alias bomb from someone's note
  }
  return (Array.isArray(tags) ? tags : tags ? [tags] : []).map((t) => String(t).replace(/^#/, ''))
}

/**
 * Applies a filled template to a note, as Obsidian does: the template's properties join the note's (new keys added,
 * lists merged, existing values kept). Returns the note's text with merged properties and the body to insert.
 */
export function applyTemplateProperties(noteText: string, template: string): { noteText: string; body: string } {
  const tfm = readFrontmatter(template)
  const body = template.slice(tfm?.end ?? 0)
  if (!tfm) return { noteText, body }
  const from = parseDocument(tfm.yaml).toJSON()
  if (!from || typeof from !== 'object') return { noteText, body }
  const doc = parseDocument(readFrontmatter(noteText)?.yaml ?? '')
  const current = (doc.toJSON() ?? {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(from as Record<string, unknown>)) {
    const existing = current[key]
    if (!(key in current) || existing === null || existing === '') doc.set(key, value)
    else if (Array.isArray(value) || Array.isArray(existing)) {
      const list = (v: unknown) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v])
      doc.set(key, [...new Set([...list(existing), ...list(value)])])
    }
  }
  return { noteText: withFrontmatter(noteText, doc.toString(YAML_STYLE)), body }
}

/** All properties as plain values (for search). */
export function frontmatterProps(text: string): Record<string, unknown> {
  const fm = readFrontmatter(text)
  try {
    const value = fm ? parseDocument(fm.yaml).toJSON() : null
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function propertyCount(text: string): number {
  const fm = readFrontmatter(text)
  if (!fm) return 0
  const doc = parseDocument(fm.yaml)
  return isMap(doc.contents) ? doc.contents.items.length : 0
}

/** A list property as strings ("a" and [a, b] both work). */
function listProperty(text: string, ...keys: string[]): string[] {
  const props = frontmatterProps(text)
  return keys.flatMap((k) => {
    const v = props[k]
    return (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String)
  })
}

/** The note's `aliases`: other names for it in [[ completion and unlinked mentions. */
export const noteAliases = (text: string): string[] => listProperty(text, 'aliases', 'alias').map((a) => a.trim()).filter(Boolean)

/** The note's `cssclasses` (and the older `cssclass`), safe to put on an element. */
export const cssClasses = (text: string): string[] =>
  listProperty(text, 'cssclasses', 'cssclass').flatMap((c) => c.split(/\s+/)).filter((c) => /^[\w-]+$/.test(c))

const ICON: Record<PropertyKind, IconNode> = { tags: Tags, list: List, checkbox: SquareCheck, number: Hash, date: Calendar, datetime: Clock, text: Text }
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Formats an ISO property date/datetime using a Moment-style pattern, independent of OS locale. */
export function formatPropertyDate(raw: string, kind: 'date' | 'datetime', fmt: string): string {
  const f = fmt.trim()
  if (!raw || !f) return raw
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(raw.trim())
  if (!m) return raw
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  const h = Number(m[4] ?? 0), min = Number(m[5] ?? 0), sec = Number(m[6] ?? 0)
  const date = new Date(y, mo - 1, d, h, min, sec)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return raw
  if (kind === 'datetime' && !/[Hhms]/.test(f.replace(/\[[^\]]*\]/g, ''))) {
    return `${formatDate(date, f)} ${formatDate(date, 'HH:mm')}`
  }
  return formatDate(date, f)
}

/** Pure immutable edit helpers for nested YAML maps (preserves key order on rename). */
export function renameNestedKey(obj: Record<string, unknown>, from: string, to: string): Record<string, unknown> | null {
  const next = to.trim()
  if (!next || next === from || next in obj) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) out[k === from ? next : k] = v
  return out
}

export function deleteNestedKey(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (k !== key) out[k] = v
  }
  return out
}

const icon = (kind: PropertyKind, object = false) => {
  const button = el('button', 'property-icon') as HTMLButtonElement
  button.tabIndex = -1 // Tab goes from field to field
  button.title = object ? tx('Вложенная YAML-карта') : tx('Тип свойства')
  button.append(createElement(object ? Braces : ICON[kind], { width: 15, height: 15, 'stroke-width': 1.75 }))
  return button
}

let focusNewOnce = false
/** The next rendered panel opens with an empty property ready to type (Ctrl+; on a note without one). */
export function focusNewProperty() {
  focusNewOnce = true
}

// A commit re-renders the panel: the field that had focus (Tab moved it, or Enter kept it) gets it back in the new one.
let refocus: { yaml: string; index: number } | null = null

export type PropertiesOptions = {
  /** A date value's link was clicked: open the daily note of that day ("YYYY-MM-DD"). */
  openDate?: (date: string) => void
  /** Alt+Down on the last property: move to the note's text. */
  leave?: () => void
}

/** Properties table. `commit` receives the new YAML; it is called on change/Enter/blur, never per keystroke. */
export function renderProperties(yaml: string, commit: (yaml: string) => void, opts: PropertiesOptions = {}): HTMLElement | null {
  const doc = parseDocument(yaml)
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return null // invalid YAML: leave the source visible
  const map = isMap(doc.contents) ? doc.contents : null
  const panel = el('div', 'properties')
  const fields = () => [...panel.querySelectorAll('input')]
  let stay: number | null = null // Enter: keep focus on this field
  const save = () => {
    const next = doc.toString(YAML_STYLE)
    setTimeout(() => { // after the change event, Tab has moved focus: remember where it went
      const index = stay ?? fields().indexOf(document.activeElement as HTMLInputElement)
      stay = null
      refocus = index >= 0 ? { yaml: next, index } : null
      commit(next)
    })
  }
  const enter = (input: HTMLInputElement) => {
    stay = fields().indexOf(input)
    input.blur()
  }

  panel.append(el('div', 'properties-heading', tx('Свойства')))

  const sugg = hooks.suggestions?.()
  const makeDatalist = (id: string, values: string[]) => {
    const dl = document.createElement('datalist')
    dl.id = id
    for (const v of values.slice(0, 100)) {
      const opt = document.createElement('option')
      opt.value = v
      dl.append(opt)
    }
    panel.append(dl)
    return id
  }
  const uid = Math.random().toString(36).slice(2, 7)
  const keysListId = sugg?.keys.length ? makeDatalist(`prop-keys-${uid}`, sugg.keys) : undefined
  const tagsListId = sugg?.tags.length ? makeDatalist(`prop-tags-${uid}`, sugg.tags) : undefined

  for (const pair of map?.items ?? []) {
    const key = String(isScalar(pair.key) ? pair.key.value : pair.key)
    const value = isScalar(pair.value) ? pair.value.value : (pair.value as { toJSON?: () => unknown })?.toJSON?.() ?? null
    const nested = isPlainObject(value)
    const kind = kindFor(key, value)
    const row = el('div', nested ? 'property is-object' : 'property')

    const name = el('input', 'property-key') as HTMLInputElement
    name.value = key
    name.title = tx('Имя свойства')
    if (keysListId) name.setAttribute('list', keysListId)
    name.onchange = () => {
      const next = name.value.trim()
      if (!next || next === key || doc.has(next)) return void (name.value = key)
      ;(pair as { key: unknown }).key = new Scalar(next)
      save()
    }
    name.onkeydown = (e) => e.key === 'Enter' && enter(name)
    const typeButton = icon(kind, nested)
    if (!nested) typeButton.onclick = (e) => void pickType(e, key, kind, value)
    const set = (v: unknown) => (doc.set(key, v), save())
    const valListId = kind === 'tags' ? tagsListId : sugg?.values[key]?.length ? makeDatalist(`prop-val-${uid}-${key.replace(/\W/g, '_')}`, sugg.values[key]) : undefined
    row.append(typeButton, name, valueEditor(kind, value, set, enter, opts.openDate, valListId))

    const remove = el('button', 'property-remove', '×') as HTMLButtonElement
    remove.title = tx('Удалить свойство')
    remove.tabIndex = -1
    remove.onclick = () => (doc.delete(key), save())
    row.append(remove)
    panel.append(row)
  }

  const add = el('button', 'property-add', tx('+ Добавить свойство')) as HTMLButtonElement
  add.onclick = () => panel.insertBefore(newRow(), add)
  panel.append(add)
  panel.addEventListener('keydown', navigate)
  if (focusNewOnce) {
    focusNewOnce = false
    queueMicrotask(() => add.click())
  } else if (refocus?.yaml === doc.toString(YAML_STYLE)) {
    const { index } = refocus
    refocus = null
    setTimeout(() => panel.isConnected && fields()[index]?.focus())
  }
  return panel

  async function pickType(e: MouseEvent, key: string, kind: PropertyKind, value: unknown) {
    const { showContextMenu } = await import('./ContextMenu') // lazy: vault.ts (and tests) import this module
    showContextMenu(e, PROPERTY_KINDS.filter((k) => k.kind !== 'tags' || key === 'tags').map((k) => ({
      label: k.kind === kind ? `${k.label} ✓` : k.label,
      icon: ICON[k.kind],
      run: () => {
        setPropertyType(key, k.kind)
        doc.set(key, convertValue(value, k.kind))
        save()
      },
    })))
  }

  /** Arrows move between rows, Alt+Down leaves the panel for the text. */
  function navigate(e: KeyboardEvent) {
    const input = e.target as HTMLInputElement
    const row = input.closest('.property')
    if (!row || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    const rows = [...panel.querySelectorAll('.property')]
    const i = rows.indexOf(row)
    if (e.altKey) {
      if (e.key === 'ArrowDown' && i === rows.length - 1 && opts.leave) {
        e.preventDefault()
        opts.leave()
      }
      return
    }
    if (input.type === 'number' || input.type.startsWith('date')) return // arrows change these values
    const target = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]
    if (!target) return
    e.preventDefault()
    const col = [...row.querySelectorAll('input')].indexOf(input)
    const inputs = target.querySelectorAll('input')
    inputs[Math.min(col, inputs.length - 1)]?.focus()
  }

  function newRow() {
    const row = el('div', 'property')
    const name = el('input', 'property-key') as HTMLInputElement
    name.placeholder = tx('имя')
    if (keysListId) name.setAttribute('list', keysListId)
    const value = el('input', 'property-value') as HTMLInputElement
    value.placeholder = tx('значение')
    const done = () => {
      const key = name.value.trim()
      if (!key || doc.has(key)) return
      const type = propertyType(key)
      doc.set(key, type ? convertValue(parseValue(value.value), type) : parseValue(value.value))
      save()
    }
    name.onkeydown = value.onkeydown = (e) => {
      if (e.key === 'Enter') name.value.trim() ? done() : row.remove()
      if (e.key === 'Escape') row.remove()
    }
    value.onchange = done
    row.append(icon('text'), name, value)
    setTimeout(() => name.focus())
    return row
  }
}

const WIKI_VAL = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/

function valueEditor(
  kind: PropertyKind,
  value: unknown,
  set: (v: unknown) => void,
  enter: (input: HTMLInputElement) => void,
  openDate?: (date: string) => void,
  listId?: string,
): HTMLElement {
  if (kind === 'tags' || kind === 'list') {
    const items = (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map(String)
    const box = el('div', 'property-value chips')
    items.forEach((item, i) => {
      const wiki = kind === 'list' ? WIKI_VAL.exec(item.trim()) : null
      const chip = el('span', kind === 'tags' ? 'chip tag' : 'chip')
      if (wiki && hooks.openLink) {
        const a = el('a', 'internal-link', wiki[2] ?? wiki[1])
        a.onclick = (e) => (e.stopPropagation(), hooks.openLink!(wiki[1]))
        chip.append(a)
      } else {
        chip.append(kind === 'tags' ? item.replace(/^#/, '') : item)
      }
      const x = el('button', 'chip-remove') as HTMLButtonElement
      x.setAttribute('aria-label', tx('Убрать'))
      x.append(createElement(X, { width: 12, height: 12, 'stroke-width': 2 }))
      x.tabIndex = -1
      x.onclick = () => set(items.filter((_, j) => j !== i))
      chip.append(x)
      box.append(chip)
    })
    const input = el('input', 'chip-input') as HTMLInputElement
    input.placeholder = items.length ? '' : tx('добавить…')
    if (listId) input.setAttribute('list', listId)
    input.onkeydown = (e) => {
      const v = input.value.trim()
      if (e.key === 'Enter' && v) set([...items, kind === 'tags' ? v.replace(/^#/, '') : v])
    }
    box.append(input)
    return box
  }
  const input = el('input', 'property-value') as HTMLInputElement
  input.onkeydown = (e) => e.key === 'Enter' && enter(input)
  if (kind === 'checkbox') {
    input.type = 'checkbox'
    input.checked = value === true
    input.onchange = () => set(input.checked)
  } else if (kind === 'number') {
    input.type = 'number'
    input.value = value == null ? '' : String(value)
    input.onchange = () => set(input.value === '' ? null : Number(input.value))
  } else if (kind === 'date' || kind === 'datetime') {
    const raw = value == null ? '' : String(value)
    const fmt = renderSettings().dateFormat.trim()
    input.type = kind === 'date' ? 'date' : 'datetime-local'
    input.value = raw
    input.onchange = () => set(input.value || null)
    const box = fmt || (openDate && raw) ? el('div', 'property-value property-date') : null
    if (fmt && box) {
      const display = el('button', `property-date-display${raw ? '' : ' is-empty'}`, raw ? formatPropertyDate(raw, kind, fmt) : tx('Выбрать дату…')) as HTMLButtonElement
      display.type = 'button'
      display.title = raw || fmt
      input.hidden = true
      display.onclick = () => {
        display.hidden = true
        input.hidden = false
        input.focus()
        try {
          ;(input as HTMLInputElement & { showPicker?: () => void }).showPicker?.()
        } catch {
          // browsers without showPicker or blocked gesture: focused input stays editable
        }
      }
      input.onblur = () => {
        input.hidden = true
        display.hidden = false
      }
      box.append(display, input)
    } else if (box) {
      box.append(input)
    }
    if (openDate && raw && box) {
      const go = el('button', 'property-date-link') as HTMLButtonElement
      go.type = 'button'
      go.tabIndex = -1
      go.title = tx('Открыть ежедневную заметку этого дня')
      go.append(createElement(CalendarArrowUp, { width: 14, height: 14, 'stroke-width': 1.75 }))
      go.onclick = () => openDate(raw.slice(0, 10))
      box.append(go)
    }
    if (box) return box
  } else if (isPlainObject(value)) {
    return nestedMapEditor(value, set, enter, 0)
  } else {
    const str = value == null ? '' : String(value)
    input.value = str
    if (listId) input.setAttribute('list', listId)
    input.onchange = () => set(parseValue(input.value))
    const wiki = WIKI_VAL.exec(str.trim())
    if (wiki && hooks.openLink) {
      const box = el('div', 'property-value property-date')
      const go = el('button', 'property-date-link') as HTMLButtonElement
      go.tabIndex = -1
      go.title = tx('Перейти по ссылке «{0}»', wiki[1])
      go.append(createElement(ExternalLink, { width: 13, height: 13, 'stroke-width': 1.75 }))
      go.onclick = () => hooks.openLink!(wiki[1])
      box.append(input, go)
      return box
    }
  }
  return input
}

/** Basic inline editor for nested YAML maps (`key: { a: 1, b: true }`) up to 3 levels deep. */
function nestedMapEditor(
  obj: Record<string, unknown>,
  set: (v: Record<string, unknown>) => void,
  enter: (input: HTMLInputElement) => void,
  depth: number,
): HTMLElement {
  const wrap = el('div', 'property-value property-object')
  for (const [subKey, subVal] of Object.entries(obj)) {
    const row = el('div', 'property-subrow')
    const kInput = el('input', 'property-subkey') as HTMLInputElement
    kInput.value = subKey
    kInput.title = tx('Ключ')
    kInput.onchange = () => {
      const next = renameNestedKey(obj, subKey, kInput.value)
      if (!next) return void (kInput.value = subKey)
      set(next)
    }
    kInput.onkeydown = (e) => e.key === 'Enter' && enter(kInput)

    let vNode: HTMLElement
    if (isPlainObject(subVal) && depth < 3) {
      vNode = nestedMapEditor(subVal, (nested) => set({ ...obj, [subKey]: nested }), enter, depth + 1)
    } else if (typeof subVal === 'boolean') {
      const cb = el('input', 'property-subval') as HTMLInputElement
      cb.type = 'checkbox'
      cb.checked = subVal
      cb.onchange = () => set({ ...obj, [subKey]: cb.checked })
      vNode = cb
    } else if (typeof subVal === 'number') {
      const num = el('input', 'property-subval') as HTMLInputElement
      num.type = 'number'
      num.value = String(subVal)
      num.onchange = () => set({ ...obj, [subKey]: num.value === '' ? null : Number(num.value) })
      num.onkeydown = (e) => e.key === 'Enter' && enter(num)
      vNode = num
    } else if (Array.isArray(subVal)) {
      const arr = el('input', 'property-subval') as HTMLInputElement
      arr.value = subVal.map(String).join(', ')
      arr.onchange = () => set({ ...obj, [subKey]: arr.value.trim() ? arr.value.split(',').map((s) => parseValue(s)) : [] })
      arr.onkeydown = (e) => e.key === 'Enter' && enter(arr)
      vNode = arr
    } else if (isPlainObject(subVal)) {
      const json = el('input', 'property-subval') as HTMLInputElement
      json.value = JSON.stringify(subVal)
      json.onchange = () => {
        try {
          const parsed = JSON.parse(json.value)
          if (isPlainObject(parsed)) set({ ...obj, [subKey]: parsed })
          else json.value = JSON.stringify(subVal)
        } catch {
          json.value = JSON.stringify(subVal)
        }
      }
      vNode = json
    } else {
      const txt = el('input', 'property-subval') as HTMLInputElement
      txt.value = subVal == null ? '' : String(subVal)
      txt.onchange = () => set({ ...obj, [subKey]: parseValue(txt.value) })
      txt.onkeydown = (e) => e.key === 'Enter' && enter(txt)
      vNode = txt
    }

    const del = el('button', 'property-subremove', '×') as HTMLButtonElement
    del.type = 'button'
    del.tabIndex = -1
    del.title = tx('Удалить поле')
    del.onclick = () => set(deleteNestedKey(obj, subKey))
    row.append(kInput, vNode, del)
    wrap.append(row)
  }

  const add = el('button', 'property-subadd', tx('+ поле')) as HTMLButtonElement
  add.type = 'button'
  add.onclick = () => {
    const row = el('div', 'property-subrow')
    const k = el('input', 'property-subkey') as HTMLInputElement
    k.placeholder = tx('ключ')
    const v = el('input', 'property-subval') as HTMLInputElement
    v.placeholder = tx('значение')
    const commit = () => {
      const key = k.value.trim()
      if (!key || key in obj) return
      set({ ...obj, [key]: parseValue(v.value) })
    }
    k.onkeydown = v.onkeydown = (e) => {
      if (e.key === 'Enter') k.value.trim() ? commit() : row.remove()
      if (e.key === 'Escape') row.remove()
    }
    v.onchange = commit
    row.append(k, v)
    wrap.insertBefore(row, add)
    k.focus()
  }
  wrap.append(add)
  return wrap
}

/** "12" -> 12, "true" -> true, "a, b" stays text. */
function parseValue(raw: string): unknown {
  const v = raw.trim()
  if (v === '') return null
  if (v === 'true' || v === 'false') return v === 'true'
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v)
  return v
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

