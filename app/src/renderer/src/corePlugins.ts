// Optional features ("core plugins"), on or off for the whole vault: meta map 'corePlugins' (id → false when off; default on).
import { useSyncExternalStore } from 'react'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

export const CORE_PLUGINS = [
  { id: 'graph', label: tx('Граф') },
  { id: 'canvas', label: tx('Холсты') },
  { id: 'bases', label: tx('Базы') },
  { id: 'daily', label: tx('Ежедневные заметки') },
  { id: 'templates', label: tx('Шаблоны') },
  { id: 'unique', label: tx('Уникальные заметки') },
  { id: 'bookmarks', label: tx('Закладки') },
  { id: 'backlinks', label: tx('Обратные ссылки') },
  { id: 'outgoing', label: tx('Исходящие ссылки') },
  { id: 'outline', label: tx('Оглавление') },
  { id: 'tags', label: tx('Теги') },
  { id: 'preview', label: tx('Предпросмотр при наведении') },
  { id: 'wordcount', label: tx('Счётчик слов') },
  { id: 'composer', label: tx('Слияние заметок') },
  { id: 'recorder', label: tx('Диктофон') },
  { id: 'slides', label: tx('Слайды') },
  { id: 'webviewer', label: tx('Встроенный браузер') },
  { id: 'history', label: tx('История версий и корзина') },
  { id: 'publish', label: tx('Публикация') },
  { id: 'random', label: tx('Случайная заметка') },
  { id: 'switcher', label: tx('Быстрый переход') },
  { id: 'workspaces', label: tx('Раскладки') },
] as const

export type CorePluginId = (typeof CORE_PLUGINS)[number]['id']

const plugins = (vault: Vault) => vault.meta.getMap<boolean>('corePlugins')

export const isPluginOn = (vault: Vault, id: CorePluginId) => plugins(vault).get(id) !== false

export function setPluginOn(vault: Vault, id: CorePluginId, on: boolean) {
  if (on) plugins(vault).delete(id)
  else plugins(vault).set(id, false)
}

function subscribe(vault: Vault, listener: () => void) {
  const map = plugins(vault)
  map.observe(listener)
  return () => map.unobserve(listener)
}

/** Re-renders when a colleague turns the feature on or off. */
export function usePluginOn(vault: Vault, id: CorePluginId): boolean {
  return useSyncExternalStore((l) => subscribe(vault, l), () => isPluginOn(vault, id))
}

/** All features at once (re-renders on any change): `on('graph')`. */
export function useCorePlugins(vault: Vault): (id: CorePluginId) => boolean {
  const key = useSyncExternalStore((l) => subscribe(vault, l), () => JSON.stringify(plugins(vault).toJSON()))
  const off = JSON.parse(key) as Record<string, boolean>
  return (id) => off[id] !== false
}
