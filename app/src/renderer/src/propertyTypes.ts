// Property types are fixed per vault (as in Obsidian): name -> type, shared through the vault's meta document.
import type * as Y from 'yjs'
import { notifyRender } from './renderSettings.ts'
import { tx } from './i18n.ts'

export type PropertyKind = 'text' | 'list' | 'number' | 'checkbox' | 'date' | 'datetime' | 'tags'
export const PROPERTY_KINDS: { kind: PropertyKind; label: string }[] = [
  { kind: 'text', label: tx('Текст') },
  { kind: 'list', label: tx('Список') },
  { kind: 'number', label: tx('Число') },
  { kind: 'checkbox', label: tx('Флажок') },
  { kind: 'date', label: tx('Дата') },
  { kind: 'datetime', label: tx('Дата и время') },
  { kind: 'tags', label: tx('Теги') },
]

let types: Y.Map<string> | null = null

/** Called once by the app with vault.meta: the registry lives in its 'propertyTypes' map. */
export function bindPropertyTypes(meta: Y.Doc) {
  types = meta.getMap<string>('propertyTypes')
  types.observe(() => notifyRender()) // a colleague changed a type: every open panel follows
}

export function propertyType(name: string): PropertyKind | undefined {
  return types?.get(name.toLowerCase()) as PropertyKind | undefined
}

export function setPropertyType(name: string, kind: PropertyKind) {
  types?.set(name.toLowerCase(), kind)
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/** The type a value looks like when the vault has none for its name. */
export function inferKind(key: string, value: unknown): PropertyKind {
  if (key === 'tags') return 'tags'
  if (key === 'aliases' || key === 'cssclasses' || Array.isArray(value)) return 'list'
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string' && DATE.test(value)) return 'date'
  if (typeof value === 'string' && DATETIME.test(value)) return 'datetime'
  return 'text'
}

/** Can a `kind` editor show this value without losing it? */
export function fits(kind: PropertyKind, value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  switch (kind) {
    case 'list': case 'tags': return Array.isArray(value) || typeof value !== 'object'
    case 'number': return typeof value === 'number'
    case 'checkbox': return typeof value === 'boolean'
    case 'date': return typeof value === 'string' && DATE.test(value)
    case 'datetime': return typeof value === 'string' && (DATETIME.test(value) || DATE.test(value))
    case 'text': return typeof value !== 'object'
  }
}

/** The type the properties panel uses: the vault's, unless this value doesn't fit it (then what it looks like). */
export function kindFor(key: string, value: unknown, registered = propertyType(key)): PropertyKind {
  return registered && fits(registered, value) ? registered : inferKind(key, value)
}

/** A value converted to another type (the user picked a new type for the property). */
export function convertValue(value: unknown, kind: PropertyKind): unknown {
  const list = Array.isArray(value) ? value.map(String) : value == null || value === '' ? [] : String(value).split(',').map((s) => s.trim()).filter(Boolean)
  const text = Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value)
  switch (kind) {
    case 'list': return list
    case 'tags': return list.map((t) => t.replace(/^#/, ''))
    case 'number': {
      const n = Number(text)
      return text.trim() && Number.isFinite(n) ? n : null
    }
    case 'checkbox': return value === true || text.trim().toLowerCase() === 'true'
    case 'date': return DATE.test(text.slice(0, 10)) ? text.slice(0, 10) : null
    case 'datetime': return DATETIME.test(text) ? text.slice(0, 16) : DATE.test(text) ? `${text}T00:00` : null
    case 'text': return text || null
  }
}

/** "2024-03-05" (or a datetime) as a local date, for the daily note of that day. */
export function localDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}
