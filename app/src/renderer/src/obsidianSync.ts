// Keeps the vault's .obsidian/ folder (Obsidian's settings on this computer) and Bedrock's settings in step, both ways:
// a file changed in Obsidian updates Bedrock, a setting changed in Bedrock is written back. Only when .obsidian exists.
import { APPEARANCE_DEFAULTS, getAppearance, updateAppearance } from './Appearance'
import { communityEnabled, setCommunityEnabled } from './communityPlugins'
import { CORE_PLUGINS, type CorePluginId, isPluginOn, setPluginOn } from './corePlugins'
import { EDITOR_DEFAULTS, type EditorSettings, getEditorSettings, setEditorSettings } from './editorSettings'
import { GRAPH_DEFAULTS } from './Graph'
import { getOverrides, setHotkeys } from './hotkeys'
import { bookmarksFromObsidian, bookmarksToObsidian, type BridgeState, changedEntries, fromObsidian, OBSIDIAN_FILES, type ObsidianBookmark, type ObsidianFile, type Section, toObsidian } from './obsidianConfig'
import { RENDER_DEFAULTS, type RenderSettings, renderSettings, setRenderSetting } from './renderSettings'
import { enabledSnippets, setSnippetEnabled, snippetMap } from './snippets'
import { DEFAULT_SETTINGS, type Vault, type VaultSettings } from './vault'

const api = () => window.bedrock.obsidian
const GRAPH_KEY = 'bedrock.graph'
const EXPORT_MS = 3000
const SNIPPET_NAME = /^[^/\\:*?"<>|\0.][^/\\:*?"<>|\0]{0,95}$/

/** What a file said when Bedrock last read or wrote it (per vault, this computer): changes since then are imported. */
type Seen = { files: Partial<Record<ObsidianFile, string>>; snippets: Record<string, string> }

const graphSettings = (): Record<string, unknown> => {
  try {
    return { ...GRAPH_DEFAULTS, ...JSON.parse(localStorage.getItem(GRAPH_KEY) ?? '{}') }
  } catch {
    return { ...GRAPH_DEFAULTS }
  }
}

let running: { vault: Vault; vaultId: string; stop: () => void } | null = null

/** Starts the bridge for `vault` (main window); returns the stop function. */
export function startObsidianBridge(vault: Vault, vaultId: string): () => void {
  running?.stop()
  const stop = bridge(vault, vaultId)
  const me = { vault, vaultId, stop }
  running = me
  return () => {
    me.stop()
    if (running === me) running = null
  }
}

function bridge(vault: Vault, vaultId: string): () => void {
  let stopped = false
  const key = `bedrock.obsidian.${vaultId}`
  const seen: Seen = (() => {
    try {
      return { files: {}, snippets: {}, ...JSON.parse(localStorage.getItem(key) ?? '{}') }
    } catch {
      return { files: {}, snippets: {} }
    }
  })()
  const save = () => localStorage.setItem(key, JSON.stringify(seen))

  const state = (): BridgeState => ({
    vault: vault.settings() as unknown as Record<string, string>,
    editor: getEditorSettings(),
    render: renderSettings(),
    appearance: getAppearance(),
    core: Object.fromEntries(CORE_PLUGINS.map((p) => [p.id, isPluginOn(vault, p.id)])),
    graph: graphSettings(),
    hotkeys: getOverrides(),
    snippets: enabledSnippets(vaultId),
    community: communityEnabled(vaultId),
    bookmarks: [...bookmarksToObsidian(vault.bookmarks.toArray(), (id) => vault.entry(id)?.path), ...missingFileBookmarks()],
  })
  /** Obsidian's bookmarks to files this vault doesn't have: Bedrock can't hold them, but writing the file must keep them. */
  const missingFileBookmarks = (): ObsidianBookmark[] => {
    const raw = seen.files['bookmarks.json']
    const items = raw === undefined ? [] : ((fromObsidian('bookmarks.json', parseOr(raw)).bookmarks ?? []) as ObsidianBookmark[])
    return items.filter((b) => b.type === 'file' && !vault.idByPath(b.path))
  }
  const defaults: Record<Section, unknown> = {
    vault: DEFAULT_SETTINGS, editor: EDITOR_DEFAULTS, render: RENDER_DEFAULTS, appearance: APPEARANCE_DEFAULTS, core: {}, graph: GRAPH_DEFAULTS,
    hotkeys: {}, snippets: [], community: [], bookmarks: [],
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

  const apply = (section: Section, k: string | null, value: unknown) => {
    switch (section) {
      case 'vault':
        return vault.setSetting(k as keyof VaultSettings, String(value))
      case 'editor':
        return setEditorSettings({ [k!]: value } as Partial<EditorSettings>)
      case 'render':
        return setRenderSetting(k as keyof RenderSettings, value as never)
      case 'appearance':
        return updateAppearance({ [k!]: value })
      case 'core':
        return setPluginOn(vault, k as CorePluginId, value as boolean)
      case 'graph':
        return localStorage.setItem(GRAPH_KEY, JSON.stringify({ ...graphSettings(), [k!]: value }))
      case 'hotkeys':
        return setHotkeys(k!, value as string[])
      case 'snippets': {
        const on = new Set(value as string[])
        for (const name of new Set([...enabledSnippets(vaultId), ...on])) setSnippetEnabled(vaultId, name, on.has(name))
        return
      }
      case 'community':
        return setCommunityEnabled(vaultId, value as string[])
      case 'bookmarks': {
        const next = bookmarksFromObsidian(value as ObsidianBookmark[], (p) => vault.idByPath(p), () => crypto.randomUUID().slice(0, 8))
        return vault.meta.transact(() => {
          vault.bookmarks.delete(0, vault.bookmarks.length)
          vault.bookmarks.push(next)
        })
      }
    }
  }

  /** A changed file: what changed since it was last seen goes into Bedrock; the first time, only over Bedrock's defaults. */
  const importFile = async (file: ObsidianFile) => {
    const text = await api().read(file).catch(() => null)
    if (stopped || text === null || text === seen.files[file]) return
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return // half-written or broken: wait for the next change
    }
    const before = seen.files[file] === undefined ? null : parseOr(seen.files[file]!)
    const now = state()
    for (const [section, k, value] of changedEntries(before === null ? null : fromObsidian(file, before), fromObsidian(file, json))) {
      const current = k === null ? now[section] : (now[section] as Record<string, unknown>)[k]
      const fallback = k === null ? defaults[section] : (defaults[section] as Record<string, unknown>)[k]
      // first sight: Bedrock's own choice stays; modules are shared by the team, so only later edits in Obsidian count
      if (before === null && (section === 'core' || !same(current, fallback))) continue
      apply(section, k, value)
    }
    seen.files[file] = text
    save()
  }

  /** Bedrock's settings written into the files (keys Bedrock doesn't know are kept). */
  const exportFiles = async () => {
    const s = state()
    for (const file of OBSIDIAN_FILES) {
      const old = seen.files[file]
      const text = `${JSON.stringify(toObsidian(file, s, old === undefined ? undefined : parseOr(old)), null, 2)}\n`
      if (text === old || (old !== undefined && same(parseOr(old), JSON.parse(text)))) continue
      seen.files[file] = text
      await api().write(file, text).catch(() => {})
    }
    save()
  }

  /** .obsidian/snippets/*.css ↔ the vault's shared snippets. */
  const importSnippets = async () => {
    const map = snippetMap(vault)
    for (const file of (await api().list('snippets').catch(() => [])) ?? []) {
      const name = file.replace(/\.css$/i, '')
      const text = await api().read(`snippets/${file}`).catch(() => null)
      if (text === null || text === seen.snippets[name]) continue
      const known = seen.snippets[name] !== undefined
      // new in Obsidian, or edited there since: take it; first sight of a name Bedrock already has with other CSS: keep Bedrock's
      if (!map.has(name) || known) map.set(name, text)
      seen.snippets[name] = text // a first-sight conflict: Bedrock's CSS is written over it by exportSnippets
    }
    save()
  }
  const exportSnippets = async () => {
    const map = snippetMap(vault)
    for (const [name, css] of map.entries()) {
      if (!SNIPPET_NAME.test(name) || seen.snippets[name] === css) continue
      seen.snippets[name] = css
      await api().write(`snippets/${name}.css`, css).catch(() => {})
    }
    for (const name of Object.keys(seen.snippets)) {
      if (map.has(name)) continue
      delete seen.snippets[name] // deleted in Bedrock: the file goes too
      await api().remove(`snippets/${name}.css`).catch(() => {})
    }
    save()
  }

  let timer: ReturnType<typeof setInterval> | undefined
  let offChanged: (() => void) | undefined
  let busy = false
  const tick = async () => {
    if (busy || stopped) return
    busy = true
    try {
      await exportFiles()
      await exportSnippets()
    } finally {
      busy = false
    }
  }
  void (async () => {
    if ((await api().list('').catch(() => null)) === null || stopped) return // no .obsidian: nothing to keep in step
    // the team's settings from the server and every file's entry first: otherwise defaults and missing files look real
    await vault.whenScanned()
    if (stopped) return
    for (const file of OBSIDIAN_FILES) await importFile(file)
    await importSnippets()
    if (stopped) return
    offChanged = api().onChanged((rel) => {
      if ((OBSIDIAN_FILES as readonly string[]).includes(rel)) void importFile(rel as ObsidianFile)
      else if (rel.startsWith('snippets/')) void importSnippets()
    })
    await tick()
    timer = setInterval(() => void tick(), EXPORT_MS)
  })()
  return () => {
    stopped = true
    clearInterval(timer)
    offChanged?.()
  }
}

function parseOr(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Creates .obsidian/ and fills it with Bedrock's settings, so Obsidian opens the vault the same way. */
export async function createObsidianFolder() {
  await api().write('app.json', '{}\n')
  restartObsidianBridge()
}

/** Restarts the .obsidian/ bridge (e.g. after a manual SAF folder import on Android). */
export function restartObsidianBridge() {
  if (!running) return
  running.stop()
  running.stop = bridge(running.vault, running.vaultId)
}

/** Does the vault have a .obsidian folder? */
export const hasObsidianFolder = async () => (await api().list('').catch(() => null)) !== null
