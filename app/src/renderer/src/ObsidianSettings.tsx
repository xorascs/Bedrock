// Settings → Obsidian: the .obsidian/ folder, custom themes and Obsidian community plugins (Restricted Mode).
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getAppearance, subscribeAppearance, updateAppearance } from './Appearance'
import { communityEnabled, type Installed, isRestricted, isRunning, listCommunityPlugins, setCommunityEnabled, setRestricted, useCommunityVersion } from './communityPlugins'
import { confirmDialog } from './ConfirmDialog'
import { createObsidianFolder, hasObsidianFolder } from './obsidianSync'
import { useObsidianThemes } from './obsidianTheme'
import { externalPluginInfo } from './plugins'
import { PluginElement, usePlugins } from './PluginsSettings'
import { Scope } from './Settings'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

export function ObsidianSection({ vault }: { vault: Vault }) {
  const [hasFolder, setHasFolder] = useState<boolean | null>(null)
  const [installed, setInstalled] = useState<Installed[]>([])
  const v = useCommunityVersion()
  usePlugins()
  const themes = useObsidianThemes()
  const cssTheme = useSyncExternalStore(subscribeAppearance, () => getAppearance().cssTheme)
  useEffect(() => void hasObsidianFolder().then(setHasFolder), [])
  useEffect(() => void listCommunityPlugins().then(setInstalled), [v])
  const restricted = isRestricted(vault.vaultId)
  const enabled = new Set(communityEnabled(vault.vaultId))

  const toggleRestricted = async (on: boolean) => {
    if (
      !on &&
      !(await confirmDialog({
        title: tx('Выключить безопасный режим?'),
        message: tx('Плагины сообщества Obsidian — сторонний код с полным доступом к хранилищу и приложению. Включайте только плагины, которым доверяете.'),
        confirmLabel: tx('Выключить'),
        danger: true,
      }))
    ) return
    setRestricted(vault.vaultId, on)
  }
  const toggle = (id: string, on: boolean) => setCommunityEnabled(vault.vaultId, on ? [...enabled, id] : [...enabled].filter((x) => x !== id))

  return (
    <>
      <h3>{tx("Папка .obsidian")}</h3>
      {hasFolder === false ? (
        <div className="setting">
          <span>
            {tx("В хранилище нет папки .obsidian")}
            <small className="muted">{tx("Создайте её — и Obsidian откроет это хранилище с теми же настройками, закладками и горячими клавишами.")}</small>
          </span>
          <button onClick={() => void createObsidianFolder().then(() => setHasFolder(true))}>{tx("Создать .obsidian")}</button>
        </div>
      ) : (
        <p className="muted modal-note">
          {tx("Настройки, закладки, горячие клавиши, граф, ежедневные заметки, шаблоны и CSS-сниппеты синхронизируются с .obsidian в обе стороны: правки в Obsidian появляются здесь, а здешние — там.")}
        </p>
      )}

      <h3>{tx("Тема Obsidian")}</h3>
      <label className="setting">
        <span>
          {tx("Тема из .obsidian/themes ")}<Scope />
          <small className="muted">{tx("Поверх цветовой схемы Bedrock; положите папку темы в .obsidian/themes")}</small>
        </span>
        <select value={cssTheme} onChange={(e) => updateAppearance({ cssTheme: e.target.value })}>
          <option value="">{tx("Нет")}</option>
          {cssTheme && !themes.includes(cssTheme) && <option value={cssTheme}>{cssTheme} {tx("(не найдена)")}</option>}
          {themes.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>

      <h3>{tx("Плагины сообщества Obsidian")}</h3>
      <label className="setting">
        <span>
          {tx("Безопасный режим ")}<Scope />
          <small className="muted">{tx("Пока он включён, плагины из .obsidian/plugins не запускаются.")}</small>
        </span>
        <input type="checkbox" checked={restricted} onChange={(e) => void toggleRestricted(e.target.checked)} />
      </label>
      {!installed.length && <p className="muted">{tx("В .obsidian/plugins нет плагинов. Установите их в Obsidian или скопируйте папку плагина туда.")}</p>}
      {installed.map((p) => {
        const info = externalPluginInfo(p.id)
        const running = isRunning(p.id)
        return (
          <div key={p.id} className="plugin-row">
            <div className="setting">
              <span>
                {p.manifest?.name ?? p.id} <span className="muted">{p.manifest?.version}</span>
                {p.manifest?.author && <small className="muted"> · {p.manifest.author}</small>}
                {p.manifest?.description && <small className="muted">{p.manifest.description}</small>}
                {p.problem && <small className="plugin-error">{p.problem}</small>}
                {info.error && <small className="plugin-error">{tx("Ошибка: ")}{info.error}</small>}
                {enabled.has(p.id) && restricted && <small className="plugin-warn">{tx("Не запущен: включён безопасный режим")}</small>}
              </span>
              <input type="checkbox" aria-label={tx("Включить {0}", p.manifest?.name ?? p.id)} disabled={!p.manifest || restricted} checked={enabled.has(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} />
            </div>
            {running &&
              info.settingsTabs.map((tab, i) => (
                <div key={i} className="plugin-settings obsidian-settings">
                  <PluginElement render={tab.render} />
                </div>
              ))}
          </div>
        )
      })}
    </>
  )
}
