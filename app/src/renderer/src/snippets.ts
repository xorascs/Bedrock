// CSS snippets: shared in the vault (meta map 'snippets': name → css), each turned on personally per vault (localStorage).
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Vault } from './vault'

const LEGACY_KEY = 'bedrock.snippets.enabled'
const storageKey = (vaultId: string) => `bedrock.snippets.enabled.${vaultId}`
const listeners = new Set<() => void>()
const enabledCache = new Map<string, string>()

function enabledJson(vaultId: string): string {
  const cached = enabledCache.get(vaultId)
  if (cached !== undefined) return cached
  const raw = localStorage.getItem(storageKey(vaultId)) ?? localStorage.getItem(LEGACY_KEY) ?? '[]'
  enabledCache.set(vaultId, raw)
  return raw
}

export function enabledSnippets(vaultId: string): string[] {
  try {
    const list = JSON.parse(enabledJson(vaultId))
    return Array.isArray(list) ? list.filter((n) => typeof n === 'string') : []
  } catch {
    return []
  }
}

export function setSnippetEnabled(vaultId: string, name: string, on: boolean) {
  const next = enabledSnippets(vaultId).filter((n) => n !== name)
  if (on) next.push(name)
  const json = JSON.stringify(next)
  enabledCache.set(vaultId, json)
  localStorage.setItem(storageKey(vaultId), json)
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

export function useEnabledSnippets(vaultId: string): string[] {
  const json = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => enabledJson(vaultId),
  )
  return useMemo(() => enabledSnippets(vaultId), [vaultId, json])
}

/** Renames a snippet for everyone; keeps it on for this user in this vault. Returns false when taken or empty. */
export function renameSnippet(vault: Vault, from: string, to: string): boolean {
  const map = snippetMap(vault)
  to = to.trim()
  if (!to || map.has(to) || !map.has(from)) return false
  vault.meta.transact(() => {
    map.set(to, map.get(from)!)
    map.delete(from)
  })
  if (enabledSnippets(vault.vaultId).includes(from)) {
    setSnippetEnabled(vault.vaultId, from, false)
    setSnippetEnabled(vault.vaultId, to, true)
  }
  return true
}

/** Injects the enabled snippets as <style> elements, live; call once near the root of a window with a vault. */
export function useSnippets(vault: Vault) {
  const snippets = useSnippetMap(vault)
  const enabled = useEnabledSnippets(vault.vaultId)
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
