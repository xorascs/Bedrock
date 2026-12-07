// React side of team plugins: Settings → Plugins, hosts for plugin-drawn DOM (panels, status bar, settings), toasts.
import { ChevronRight, X } from 'lucide'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { confirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { isWeb, useBackHandler } from './mobile'
import { parseHeader, pluginId, type PluginManifest } from './pluginModel'
import {
  disablePlugin,
  enablePlugin,
  installPlugin,
  pluginList,
  pluginPanels,
  pluginsVersion,
  pluginStatusItems,
  removePlugin,
  subscribePlugins,
} from './plugins'
import type { Panel } from './Sidebars'
import { Scope } from './Settings'
import './plugins.css'
import { tx } from './i18n.ts'

/** Re-renders when plugins load, unload or register something. */
export const usePlugins = () => useSyncExternalStore(subscribePlugins, pluginsVersion)

/** Mounts a plugin's `render(el)` into a div; its returned cleanup runs on unmount. Errors stay in the div. */
export function PluginElement({ render }: { render: (el: HTMLElement) => void | (() => void) }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    let cleanup: void | (() => void)
    try {
      cleanup = render(el)
    } catch (e) {
      el.textContent = tx("Ошибка плагина: {0}", (e as Error).message)
      el.classList.add('plugin-error')
    }
    return () => {
      try {
        cleanup?.()
      } catch (e) {
        console.error(e)
      }
      el.replaceChildren()
    }
  }, [render])
  return <div ref={ref} className="plugin-element" />
}

/** Plugins' sidebar tabs, in the shape of the app's panel list. */
export function pluginSidePanels(): Panel[] {
  return pluginPanels().map((p) => ({ id: p.id, title: p.title, icon: p.icon, defaultSide: p.side, render: () => <PluginElement key={p.id} render={p.render} /> }))
}

/** Hosts the elements plugins put in the status bar. */
export function PluginStatusItems() {
  const v = usePlugins()
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => ref.current?.replaceChildren(...pluginStatusItems()), [v])
  return <span ref={ref} className="plugin-status" />
}

type Pending = { id: string; manifest: PluginManifest }

/** Settings → Plugins: the vault's plugins, each enabled personally after a warning. */
export function PluginsSection() {
  usePlugins()
  const web = isWeb()
  const plugins = pluginList()
  const [confirming, setConfirming] = useState<{ id: string; manifest: PluginManifest } | null>(null)
  const [naming, setNaming] = useState<Pending | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const install = async ({ id, manifest }: Pending) => {
    if (
      plugins.some((p) => p.id === id) &&
      !(await confirmDialog({
        title: tx('Заменить плагин?'),
        message: tx("Плагин «{0}» уже есть. Заменить его код у всех участников?", id),
        confirmLabel: tx('Заменить'),
        danger: true,
      }))
    ) return
    installPlugin(id, manifest)
  }
  const pick = async (f: File | undefined) => {
    if (!f) return
    const code = await f.text()
    const h = parseHeader(code)
    const fallback = f.name.replace(/\.m?js$/i, '')
    const pending = {
      id: pluginId(h.id ?? h.name ?? fallback),
      manifest: { name: h.name ?? fallback, version: h.version ?? '1.0.0', description: h.description ?? '', author: h.author ?? '', code },
    }
    if (h.name) void install(pending)
    else setNaming(pending)
  }

  return (
    <>
      {web && (
        <p className="muted modal-note">
          {tx("В веб-версии запуск сторонних JS-плагинов отключён для защиты токенов сессии и локального кэша браузера.")}
        </p>
      )}
      <p className="muted modal-note">
        {tx("Плагины общие: их код хранится в хранилище и виден всем. Запускается плагин только у тех, кто его включил ")}<Scope />.
      </p>
      {plugins.map((p) => (
        <div key={p.id} className="plugin-row">
          <div className="setting">
            <span>
              {p.name} <span className="muted">{p.version}</span>
              {p.author && <small className="muted"> · {p.author}</small>}
              {p.description && <small className="muted">{p.description}</small>}
              {p.state === 'changed' && <small className="plugin-warn">{tx("Код изменился — плагин выключен, пока вы не включите его снова")}</small>}
              {p.error && <small className="plugin-error">{tx("Ошибка: ")}{p.error}</small>}
            </span>
            <span className="row-actions">
              <button
                className="icon-btn"
                title={tx("Удалить для всех")}
                aria-label={tx("Удалить для всех")}
                onClick={() =>
                  void confirmDialog({
                    title: tx('Удалить плагин?'),
                    message: tx("Удалить плагин «{0}» у всех участников?", p.name),
                    confirmLabel: tx('Удалить'),
                    danger: true,
                  }).then((ok) => ok && removePlugin(p.id))
                }
              >
                <Icon icon={X} size={14} />
              </button>
              <input
                type="checkbox"
                aria-label={tx("Включить {0}", p.name)}
                checked={p.state === 'on'}
                onChange={(e) => (e.target.checked ? setConfirming({ id: p.id, manifest: p }) : disablePlugin(p.id))}
              />
            </span>
          </div>
          {p.state === 'on' &&
            p.settingsTabs.map((tab, i) => (
              <div key={i} className="plugin-settings">
                <h3>{tab.name}</h3>
                <PluginElement render={tab.render} />
              </div>
            ))}
        </div>
      ))}
      {!plugins.length && <p className="muted">{tx("В хранилище пока нет плагинов.")}</p>}
      <div>
        <button onClick={() => file.current?.click()}>{tx("Установить из файла…")}</button>
        <input
          ref={file}
          type="file"
          accept=".js,.mjs,text/javascript"
          hidden
          onChange={(e) => {
            void pick(e.target.files?.[0])
            e.target.value = '' // the same file can be picked again
          }}
        />
      </div>
      {naming && <NameDialog pending={naming} onOk={(p) => (void install(p), setNaming(null))} onClose={() => setNaming(null)} />}
      {confirming && <WarningDialog {...confirming} onOk={() => (enablePlugin(confirming.id, confirming.manifest.code), setConfirming(null))} onClose={() => setConfirming(null)} />}
    </>
  )
}

function WarningDialog({ manifest, onOk, onClose }: { id: string; manifest: PluginManifest; onOk: () => void; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal plugin-warning" role="alertdialog" aria-label={tx("Включить плагин")}>
        <div className="modal-head">
          <h2>{tx("Включить «")}{manifest.name}»?</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <p>
          {tx("Плагин — это программа, которая выполняется на вашем компьютере с доступом ко всем заметкам хранилища и к сети. Включайте только плагины от тех, кому доверяете")}{manifest.author ? tx(" (автор: {0})", manifest.author) : ''}{tx(". Если кто-то изменит код, плагин выключится до вашего повторного подтверждения.")}
        </p>
        <details className="plugin-code">
          <summary><Icon icon={ChevronRight} size={14} className="disclosure-chevron" />{tx("Показать код")}</summary>
          <pre>{manifest.code}</pre>
        </details>
        <div className="row-actions">
          <button onClick={onClose}>{tx("Отмена")}</button>
          <button className="btn-primary" autoFocus onClick={onOk}>{tx("Включить")}</button>
        </div>
      </div>
    </div>
  )
}

/** A file without a `// @name` header: the user names it. */
function NameDialog({ pending, onOk, onClose }: { pending: Pending; onOk: (p: Pending) => void; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  const [name, setName] = useState(pending.manifest.name)
  const [description, setDescription] = useState('')
  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onOk({ id: pluginId(name.trim()), manifest: { ...pending.manifest, name: name.trim(), description: description.trim() } })
        }}
      >
        <div className="modal-head">
          <h2>{tx("Новый плагин")}</h2>
          <button type="button" onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <input autoFocus value={name} placeholder={tx("Название")} aria-label={tx("Название")} onChange={(e) => setName(e.target.value)} />
        <input value={description} placeholder={tx("Что он делает")} aria-label={tx("Описание")} onChange={(e) => setDescription(e.target.value)} />
        <button className="btn-primary" type="submit" disabled={!name.trim()}>{tx("Установить")}</button>
      </form>
    </div>
  )
}
