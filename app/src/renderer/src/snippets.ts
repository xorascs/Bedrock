// CSS snippets: shared in the vault (meta map 'snippets': name → css), each turned on personally (localStorage).
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Vault } from './vault'

const KEY = 'bedrock.snippets.enabled' // shortcut: one set of names for all vaults; key it by vault if names start to clash
const listeners = new Set<() => void>()
let enabledCache: string | null = null

const enabledJson = () => (enabledCache ??= localStorage.getItem(KEY) ?? '[]')
export function enabledSnippets(): string[] {
  try {
    const list = JSON.parse(enabledJson())
    return Array.isArray(list) ? list.filter((n) => typeof n === 'string') : []
  } catch {
    return []
  }
}

export function setSnippetEnabled(name: string, on: boolean) {
  const next = enabledSnippets().filter((n) => n !== name)
  if (on) next.push(name)
  enabledCache = JSON.stringify(next)
  localStorage.setItem(KEY, enabledCache)
  for (const l of listeners) l()
}

export const snippetMap = (vault: Vault) => vault.meta.getMap<string>('snippets')

/** name → css, re-rendering when a colleague edits a snippet. */
export function useSnippetMap(vault: Vault): Record<string, string> {
  const json = useSyncExternalStore(
    (l) => {
      const map = snippetMap(vault)
      map.observe(l)
      return () => map.unobserve(l)
    },
    () => JSON.stringify(snippetMap(vault).toJSON()),
  )
  return useMemo(() => JSON.parse(json), [json])
}

export function useEnabledSnippets(): string[] {
  const json = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), enabledJson)
  return useMemo(() => enabledSnippets(), [json])
}

/** Renames a snippet for everyone; keeps it on for this user. Returns false when the name is taken or empty. */
export function renameSnippet(vault: Vault, from: string, to: string): boolean {
  const map = snippetMap(vault)
  to = to.trim()
  if (!to || map.has(to) || !map.has(from)) return false
  vault.meta.transact(() => {
    map.set(to, map.get(from)!)
    map.delete(from)
  })
  if (enabledSnippets().includes(from)) {
    setSnippetEnabled(from, false)
    setSnippetEnabled(to, true)
  }
  return true
}

/** Injects the enabled snippets as <style> elements, live; call once near the root of a window with a vault. */
export function useSnippets(vault: Vault) {
  const snippets = useSnippetMap(vault)
  const enabled = useEnabledSnippets()
  useEffect(() => {
    const styles = enabled.filter((n) => n in snippets).map((name) => {
      const el = document.createElement('style')
      el.dataset.snippet = name
      el.textContent = snippets[name]
      return el
    })
    document.head.append(...styles)
    return () => styles.forEach((el) => el.remove())
  }, [snippets, enabled])
}
