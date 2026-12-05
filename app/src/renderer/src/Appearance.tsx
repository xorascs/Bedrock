import { RotateCcw, X } from 'lucide'
import { PluginsSection } from './PluginsSettings'
import { Icon } from './Icon'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Command } from './appContext'
import { EditorSettingsSection } from './EditorSettingsSection'
import { FilesSettingsSection } from './FilesSettings'
import { BrowserSection, CorePluginsSection, HotkeysSettings, Scope, ServerSection, SnippetsSection, SpellcheckSection, UpdatesSection } from './Settings'
import { formatDate } from './templates'
import { THEMES, themeCss, themePreview, titleBarColours } from './theme'
import type { Vault, VaultSettings } from './vault'
import { type Lang, LANG, setLanguage, tx } from './i18n.ts'

type Settings = { theme: 'system' | 'light' | 'dark'; colours: string; accent: string; textFont: string; monoFont: string; fontSize: number; readableWidth: boolean }

const KEY = 'bedrock.appearance' // personal: kept on this computer, not in the vault
const DEFAULTS: Settings = { theme: 'system', colours: '', accent: '', textFont: '', monoFont: '', fontSize: 16, readableWidth: true }
const FONTS = ['Segoe UI', 'Inter', 'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Roboto', 'Open Sans', 'PT Sans', 'PT Serif']
const MONO = ['Consolas', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', 'Courier New']
const ACCENTS = ['#0d7480', '#0f7f62', '#3d7a3a', '#1f63c9', '#4a5bd4', '#7651c8', '#b8336a', '#c62828', '#c2410c', '#9a6407', '#a4572a', '#5d6b72']

let settings: Settings = read()
const listeners = new Set<() => void>()

function read(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

function update(patch: Partial<Settings>) {
  settings = { ...settings, ...patch }
  localStorage.setItem(KEY, JSON.stringify(settings))
  for (const l of listeners) l()
}
const useSettings = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => settings)

const dark = matchMedia('(prefers-color-scheme: dark)')
const quote = (font: string) => (font ? `"${font.replace(/["\\]/g, '')}", ` : '')

/** Applies theme, colours and fonts to the page; call once near the root of every window. */
export function useAppearance() {
  const s = useSettings()
  const [systemDark, setSystemDark] = useState(dark.matches)
  useEffect(() => {
    const onChange = () => setSystemDark(dark.matches)
    dark.addEventListener('change', onChange)
    return () => dark.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    const root = document.documentElement
    const theme = s.theme === 'system' ? (systemDark ? 'dark' : 'light') : s.theme
    root.dataset.theme = theme
    window.bedrock.setTheme(theme, titleBarColours(s.colours, theme === 'dark'))
    root.style.setProperty('--font-text', `${quote(s.textFont)}var(--font-default)`)
    root.style.setProperty('--font-mono', `${quote(s.monoFont)}var(--font-mono-default)`)
    root.style.setProperty('--font-size', `${s.fontSize}px`)
    root.style.setProperty('--line-width', s.readableWidth ? '760px' : 'none')
  }, [s, systemDark])
  useEffect(() => {
    // After styles.css in <head>, so it wins; CSS snippets come later still.
    const style = document.createElement('style')
    style.dataset.bedrockTheme = ''
    style.textContent = themeCss(s.colours, s.accent)
    document.head.append(style)
    return () => style.remove()
  }, [s.colours, s.accent])
}

/** Theme, colours, fonts (all personal). */
function AppearanceSection() {
  const s = useSettings()
  // Previews show the mode in use: the setting, or the system's when it follows the system.
  const dark = s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  return (
    <>
      <label className="setting">
        <span>Язык интерфейса · Language <Scope /></span>
        <select value={LANG} onChange={(e) => void setLanguage(e.target.value as Lang)}>
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </label>
      <label className="setting">
        <span>{tx("Тема ")}<Scope /></span>
        <select value={s.theme} onChange={(e) => update({ theme: e.target.value as Settings['theme'] })}>
          <option value="system">{tx("Как в системе")}</option>
          <option value="light">{tx("Светлая")}</option>
          <option value="dark">{tx("Тёмная")}</option>
        </select>
      </label>
      <div className="setting setting-block">
        <span>{tx("Цветовая схема ")}<Scope /></span>
        <div className="theme-grid" role="radiogroup" aria-label={tx("Цветовая схема")}>
          {THEMES.map((t) => {
            const c = themePreview(t.id, dark, s.accent)
            return (
              <button key={t.id} role="radio" aria-checked={s.colours === t.id} className={`theme-card${s.colours === t.id ? ' is-on' : ''}`} onClick={() => update({ colours: t.id })}>
                <span className="theme-preview" style={{ background: c.bg, borderColor: c.border }} aria-hidden="true">
                  <span className="theme-side" style={{ background: c['bg-side'] }}>
                    <i style={{ background: c.muted }} /><i style={{ background: c.accent }} /><i style={{ background: c.muted }} />
                  </span>
                  <span className="theme-page" style={{ background: c.surface }}>
                    <i style={{ background: c.text }} /><i style={{ background: c.muted }} /><i style={{ background: c.muted }} />
                    <b style={{ background: c.accent }} />
                  </span>
                </span>
                <span className="theme-name">{t.label}</span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="setting">
        <span>{tx("Акцентный цвет ")}<Scope /></span>
        <span className="accent-picker">
          {ACCENTS.map((c) => (
            <button key={c} className={`accent-swatch${s.accent === c ? ' is-on' : ''}`} style={{ background: c }} title={c} aria-label={tx("Акцент {0}", c)} onClick={() => update({ accent: c })} />
          ))}
          <input type="color" value={s.accent || '#0d7480'} title={tx("Свой цвет")} aria-label={tx("Свой цвет")} onChange={(e) => update({ accent: e.target.value })} />
          {s.accent && (
            <button className="icon-btn" title={tx("Цвет схемы")} aria-label={tx("Цвет схемы")} onClick={() => update({ accent: '' })}>
              <Icon icon={RotateCcw} />
            </button>
          )}
        </span>
      </div>
      <label className="setting">
        <span>{tx("Шрифт текста ")}<Scope /></span>
        <input list="fonts" placeholder={tx("По умолчанию")} value={s.textFont} onChange={(e) => update({ textFont: e.target.value })} />
      </label>
      <label className="setting">
        <span>{tx("Моноширинный шрифт ")}<Scope /></span>
        <input list="mono-fonts" placeholder={tx("По умолчанию")} value={s.monoFont} onChange={(e) => update({ monoFont: e.target.value })} />
      </label>
      <label className="setting">
        <span>{tx("Размер шрифта: ")}{s.fontSize}px <Scope /></span>
        <input type="range" min={12} max={24} value={s.fontSize} onChange={(e) => update({ fontSize: Number(e.target.value) })} />
      </label>
      <label className="setting">
        <span>{tx("Ограничить ширину строки ")}<Scope /></span>
        <input type="checkbox" checked={s.readableWidth} onChange={(e) => update({ readableWidth: e.target.checked })} />
      </label>
      <p className="muted modal-note">{tx("Масштаб интерфейса: Ctrl+колесо мыши, Ctrl+= / Ctrl+− / Ctrl+0 (личная).")}</p>
      <datalist id="fonts">{FONTS.map((f) => <option key={f} value={f} />)}</datalist>
      <datalist id="mono-fonts">{MONO.map((f) => <option key={f} value={f} />)}</datalist>
    </>
  )
}

type Section = 'appearance' | 'server' | 'snippets' | 'hotkeys' | 'plugins' | 'community' | 'browser' | 'updates'

/** Settings: appearance and editor; with `vault` also CSS snippets and core plugins; with `commands` also hotkeys. */
export function Appearance({ onClose, vault, commands, initial }: { onClose: () => void; vault?: Vault; commands?: Command[]; initial?: Section }) {
  const [section, setSection] = useState<Section>(initial ?? 'appearance')
  const sections: [Section, string][] = [
    ['appearance', tx('Внешний вид и редактор')],
    ['server', tx('Сервер')],
    ...(vault ? ([['snippets', tx('CSS-сниппеты')]] as [Section, string][]) : []),
    ...(commands ? ([['hotkeys', tx('Горячие клавиши')]] as [Section, string][]) : []),
    ...(vault ? ([['plugins', tx('Модули')], ['community', tx('Плагины')]] as [Section, string][]) : []),
    ['browser', tx('Браузер')],
    ['updates', tx('Обновления')],
  ]
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide settings-modal">
        <div className="modal-head">
          <h2>{tx("Настройки")}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <nav className="settings-nav">
          {sections.map(([id, label]) => (
            <button key={id} className={section === id ? 'is-on' : ''} onClick={() => setSection(id)}>{label}</button>
          ))}
        </nav>
        {section === 'appearance' && (
          <>
            <AppearanceSection />
            <p className="muted modal-note">{tx("Настройки редактора ниже — ")}<Scope />{tx(": только на этом компьютере.")}</p>
            <EditorSettingsSection />
            <h3>{tx("Орфография")}</h3>
            <SpellcheckSection />
          </>
        )}
        {section === 'server' && <ServerSection />}
        {section === 'snippets' && vault && <SnippetsSection vault={vault} />}
        {section === 'hotkeys' && commands && <HotkeysSettings commands={commands} />}
        {section === 'plugins' && vault && <CorePluginsSection vault={vault} />}
        {section === 'community' && vault && <PluginsSection />}
        {section === 'browser' && <BrowserSection />}
        {section === 'updates' && <UpdatesSection />}
      </div>
    </div>
  )
}

/** Templates, daily and unique notes, files and links: shared settings, the same for everyone in the vault. */
export function VaultSettingsDialog({ vault, onClose }: { vault: Vault; onClose: () => void }) {
  const s = vault.settings()
  const templates = vault.templates()
  const field = (key: keyof VaultSettings, label: string, hint?: string) => (
    <label className="setting">
      <span>
        {label} <Scope shared />
        {hint && <small className="muted"> {hint}</small>}
      </span>
      <input key={String(s[key])} defaultValue={String(s[key])} onBlur={(e) => vault.setSetting(key, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </label>
  )
  const template = (key: 'dailyTemplate' | 'uniqueTemplate', label: string) => (
    <label className="setting">
      <span>{label} <Scope shared /></span>
      <select value={s[key]} onChange={(e) => vault.setSetting(key, e.target.value)}>
        <option value="">{tx("Без шаблона")}</option>
        {templates.map((t) => <option key={t.id} value={t.path}>{t.path.replace(/\.md$/, '')}</option>)}
      </select>
    </label>
  )
  const now = new Date()
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide">
        <div className="modal-head">
          <h2>{tx("Настройки хранилища")}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <p className="muted modal-note">{tx("Все настройки здесь — ")}<Scope shared />{tx(": одинаковые у всех участников. Форматы дат — как в Obsidian: YYYY, MM, DD, dddd, MMMM, HH, mm.")}</p>
        <h3>{tx("Шаблоны")}</h3>
        {field('templateFolder', tx('Папка шаблонов'))}
        {field('dateFormat', tx('Формат {{date}}'), formatDate(now, s.dateFormat))}
        {field('timeFormat', tx('Формат {{time}}'), formatDate(now, s.timeFormat))}
        <h3>{tx("Ежедневные заметки")}</h3>
        {field('dailyFolder', tx('Папка'), s.dailyFolder ? undefined : tx('(корень)'))}
        {field('dailyFormat', tx('Формат имени'), formatDate(now, s.dailyFormat))}
        {template('dailyTemplate', tx('Шаблон'))}
        {field('timezone', tx('Часовой пояс команды'), tx('«Сегодня» для заметок, которые дописывают REST API и MCP'))}
        <h3>{tx("Уникальные заметки")}</h3>
        {field('uniqueFolder', tx('Папка'), s.uniqueFolder ? undefined : tx('(корень)'))}
        {template('uniqueTemplate', tx('Шаблон'))}
        <FilesSettingsSection vault={vault} />
      </div>
    </div>
  )
}
