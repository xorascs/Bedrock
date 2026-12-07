// Obsidian community plugins from the vault's .obsidian/plugins/<id>/ (manifest.json, main.js, styles.css, data.json).
// They run only after this person turns Restricted Mode off and enables them, as in Obsidian; enabled ids are kept
// in step with .obsidian/community-plugins.json (obsidianSync.ts). Code runs as CommonJS with require('obsidian').
import { EditorView } from '@codemirror/view'
import { useSyncExternalStore } from 'react'
import type { AppCtx } from './appContext'
import { isAndroid, isCommunityPluginSupported, isWeb } from './mobile'
import { notify } from './notice'
import { bindObsidianApi, construct, Editor, editorEditorField, editorInfoField, editorLivePreviewField, MarkdownView, obsidianRequire, type Plugin, type PluginManifest, vaultEvent, WorkspaceLeaf } from './obsidianApi'
import { installObsidianDom } from './obsidianDom'
import './obsidian-compat.css'
import { hostPlugin } from './plugins'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

const ID = /^[\w.-]{1,100}$/
const enabledKey = (vaultId: string) => `bedrock.community.${vaultId}`
const restrictedKey = (vaultId: string) => `bedrock.community.restricted.${vaultId}`

let version = 0
const listeners = new Set<() => void>()
const bump = () => {
  version++
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
/** Re-renders when the enabled set, Restricted Mode or a plugin's state changes. */
export const useCommunityVersion = () => useSyncExternalStore(subscribe, () => version)

/** Enabled community plugins (this computer, this vault). */
export function communityEnabled(vaultId: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(enabledKey(vaultId)) ?? '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && ID.test(x)) : []
  } catch {
    return []
  }
}
export function setCommunityEnabled(vaultId: string, ids: string[]) {
  localStorage.setItem(enabledKey(vaultId), JSON.stringify([...new Set(ids)].filter((x) => ID.test(x))))
  bump()
  runtime?.sync()
}
/** Restricted Mode: on (no community plugin runs) until this person turns it off. */
export const isRestricted = (vaultId: string) => localStorage.getItem(restrictedKey(vaultId)) !== '0'
export function setRestricted(vaultId: string, on: boolean) {
  if (on) localStorage.removeItem(restrictedKey(vaultId))
  else localStorage.setItem(restrictedKey(vaultId), '0')
  bump()
  runtime?.sync()
}

export type Installed = { id: string; dir: string; manifest: PluginManifest | null; problem?: string }

/** Plugins in .obsidian/plugins, with their manifests. */
export async function listCommunityPlugins(): Promise<Installed[]> {
  const dirs = ((await window.bedrock.obsidian.list('plugins').catch(() => [])) ?? []).filter((d) => ID.test(d))
  return Promise.all(
    dirs.map(async (dir): Promise<Installed> => {
      const text = await window.bedrock.obsidian.read(`plugins/${dir}/manifest.json`).catch(() => null)
      if (text === null) return { id: dir, dir, manifest: null, problem: tx('Нет manifest.json') }
      try {
        const m = JSON.parse(text) as PluginManifest
        const id = typeof m.id === 'string' && ID.test(m.id) ? m.id : dir
        return { id, dir, manifest: { ...m, id, name: String(m.name ?? id), version: String(m.version ?? '') } }
      } catch {
        return { id: dir, dir, manifest: null, problem: tx('manifest.json не читается') }
      }
    }),
  ).then((list) => list.sort((a, b) => (a.manifest?.name ?? a.id).localeCompare(b.manifest?.name ?? b.id)))
}

type Running = { plugin: Plugin; dispose: () => void; style: HTMLStyleElement | null }
let runtime: { sync: () => void } | null = null
const running = new Map<string, Running>()
export const isRunning = (id: string) => running.has(id)

/** Re-scans .obsidian/plugins (used after a manual SAF folder import on Android). */
export function refreshCommunityPlugins() {
  bump()
  runtime?.sync()
}

/** Runs the enabled community plugins of `vault` (main window) and follows changes; returns the stop function. */
export function startCommunityPlugins(vault: Vault, vaultId: string, ctx: () => AppCtx, runCommand: (id: string) => boolean): () => void {
  if (isWeb()) return () => {} // Arbitrary community JS plugins stay disabled in web mode to protect session tokens.
  let stopped = false
  let compat: ReturnType<typeof hostPlugin> = null
  let app: ReturnType<typeof bindObsidianApi> = null
  const loading = new Set<string>()
  const failed = new Set<string>()

  /** The API and the hidden host that feeds vault and editor events to it, made when the first plugin loads. */
  const ensureApp = () => {
    if (app) return app
    installObsidianDom()
    app = bindObsidianApi({ vault, vaultId, ctx, runCommand })
    compat = hostPlugin('__obsidian-compat', { name: 'Obsidian compatibility', version: '', author: '' })
    if (compat) {
      for (const kind of ['create', 'modify', 'rename', 'delete'] as const) compat.api.on(kind, (e) => vaultEvent(kind, e.path, e.oldPath))
      compat.api.registerEditorExtension([
        editorInfoField,
        editorLivePreviewField,
        editorEditorField,
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || !app) return
          const path = ctx().activeFile?.path
          const file = path ? app.vault.getFileByPath(path) : null
          app.workspace.trigger('editor-change', new Editor(u.view), new MarkdownView(new WorkspaceLeaf(app), u.view, file ?? undefined))
        }),
      ])
    }
    return app
  }

  const load = async (item: Installed) => {
    if (loading.has(item.id) || running.has(item.id) || failed.has(item.id) || !item.manifest || !isCommunityPluginSupported(item.manifest, isAndroid())) return
    loading.add(item.id)
    const dir = `plugins/${item.dir}`
    const ph = hostPlugin(item.id, { name: item.manifest.name, version: item.manifest.version, author: item.manifest.author ?? '' })
    if (!ph) return void loading.delete(item.id)
    let url = ''
    try {
      const code = await window.bedrock.obsidian.read(`${dir}/main.js`)
      if (code === null) throw new Error(tx('Нет main.js'))
      const a = ensureApp()!
      // CommonJS in an ES module (the window allows blob: scripts, not eval); `this` is module.exports, as in Node
      url = URL.createObjectURL(new Blob([`export default function (module, exports, require, global, process) {\n${code}\n}`], { type: 'text/javascript' }))
      const mod = (await import(/* @vite-ignore */ url)) as { default: (...args: unknown[]) => void }
      const module = { exports: {} as Record<string, unknown> }
      mod.default.call(module.exports, module, module.exports, obsidianRequire, window, { platform: isAndroid() ? 'android' : (window.bedrock?.platform ?? 'win32'), env: {}, versions: {} })
      const Cls = (module.exports.default ?? module.exports) as new (...args: unknown[]) => Plugin
      if (typeof Cls !== 'function') throw new Error(tx('main.js не экспортирует класс плагина'))
      if (stopped || !wanted().has(item.id)) return ph.dispose()
      const plugin = construct({ id: item.id, api: ph.api, fail: ph.fail, dir }, () => new Cls(a, { ...item.manifest!, dir: `.obsidian/${dir}` }))
      const css = await window.bedrock.obsidian.read(`${dir}/styles.css`).catch(() => null)
      let style: HTMLStyleElement | null = null
      if (css) {
        style = document.createElement('style')
        style.dataset.obsidianPlugin = item.id
        style.textContent = css
        document.head.append(style)
      }
      running.set(item.id, { plugin, dispose: ph.dispose, style })
      a.plugins.plugins[item.id] = plugin
      a.plugins.enabledPlugins.add(item.id)
      plugin._loaded = true
      await plugin.onload()
      for (const c of plugin._children) c.load()
    } catch (e) {
      failed.add(item.id)
      ph.fail(e)
      const r = running.get(item.id)
      if (r) unload(item.id)
      else ph.dispose()
      notify(tx("Плагин «{0}» не запустился: {1}", item.manifest.name, (e as Error).message ?? String(e)))
    } finally {
      if (url) URL.revokeObjectURL(url)
      loading.delete(item.id)
      bump()
    }
  }

  const unload = (id: string) => {
    const r = running.get(id)
    if (!r) return
    running.delete(id)
    try {
      r.plugin.unload()
    } catch (e) {
      console.error(`Obsidian plugin ${id}:`, e)
    }
    r.dispose()
    r.style?.remove()
    if (app) {
      delete app.plugins.plugins[id]
      app.plugins.enabledPlugins.delete(id)
    }
    bump()
  }

  const wanted = () => new Set(isRestricted(vaultId) ? [] : communityEnabled(vaultId))
  const sync = async () => {
    const want = wanted()
    for (const id of [...failed]) if (!want.has(id)) failed.delete(id)
    for (const id of [...running.keys()]) if (!want.has(id)) unload(id)
    if (!want.size || stopped) return
    for (const item of await listCommunityPlugins()) if (want.has(item.id)) await load(item)
  }
  runtime = { sync: () => void sync() }

  // a plugin's files changed (an update, a rebuild): run the new code
  const off = window.bedrock.obsidian.onChanged((rel) => {
    const m = /^plugins\/([^/]+)\/(main\.js|manifest\.json|styles\.css)$/.exec(rel)
    if (!m) return
    failed.clear()
    for (const id of [...running.keys()]) if (id === m[1]) unload(id)
    void sync()
  })
  void sync()
  return () => {
    stopped = true
    off()
    for (const id of [...running.keys()]) unload(id)
    compat?.dispose()
    bindObsidianApi(null)
    runtime = null
  }
}
