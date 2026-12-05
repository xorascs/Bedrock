// Pure parts of the plugin system (no DOM): code hash, header parsing, personal "enabled" bookkeeping.

/** What the vault stores per plugin (meta map 'plugins', id → manifest). */
export type PluginManifest = { name: string; version: string; description: string; author: string; code: string }

/** Personal: plugin id → the exact code the user confirmed. Other code (a colleague's edit) is not run.
 *  The code itself, not a hash: a short hash could be matched by crafted code and skip the warning. */
export type EnabledMap = Record<string, string>

/** cyrb53: fast, stable, sync; tells a loaded plugin its code changed (trust is decided by exact code, see pluginState). */
export function codeHash(code: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** 'on': confirmed this exact code; 'changed': confirmed an older code; 'off': never enabled (or disabled). */
export function pluginState(enabled: EnabledMap, id: string, code: string): 'on' | 'off' | 'changed' {
  const hash = enabled[id]
  if (!hash) return 'off'
  return hash === code ? 'on' : 'changed'
}

/** Enables `code` (null disables); returns a new map. */
export function setEnabled(enabled: EnabledMap, id: string, code: string | null): EnabledMap {
  const next = { ...enabled }
  if (code === null) delete next[id]
  else next[id] = code
  return next
}

export type PluginHeader = Partial<Omit<PluginManifest, 'code'>> & { id?: string }
const HEADER_KEYS = ['id', 'name', 'version', 'description', 'author'] as const

/** Reads `// @name Value` lines from the leading comment block of a plugin file. */
export function parseHeader(code: string): PluginHeader {
  const header: PluginHeader = {}
  for (const line of code.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    if (!t.startsWith('//')) break
    const m = /^\/\/\s*@(\w+)\s+(.+)$/.exec(t)
    const key = m?.[1] as (typeof HEADER_KEYS)[number] | undefined
    if (m && key && HEADER_KEYS.includes(key)) header[key] = m[2].trim()
  }
  return header
}

/** A plugin id from its header or name: lowercase letters, digits and dashes. */
export function pluginId(nameOrId: string): string {
  return (
    nameOrId
      .toLowerCase()
      .replace(/[^a-z0-9а-яё]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'plugin'
  )
}
