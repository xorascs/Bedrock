import { RefreshCw, RotateCcw, X } from 'lucide'
import { ObsidianSection } from './ObsidianSettings'
import { PluginsSection } from './PluginsSettings'
import { Icon } from './Icon'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Command } from './appContext'
import { EditorSettingsSection } from './EditorSettingsSection'
import { FilesSettingsSection } from './FilesSettings'
import { ensureGithubTree, getTreeState, githubConfig, githubVersion, subscribeGithub } from './githubClient'
import { BrowserSection, CorePluginsSection, HotkeysSettings, Scope, ServerSection, SnippetsSection, SpellcheckSection, UpdatesSection } from './Settings'
import { formatDate } from './templates'
import { THEMES, themeCss, themePreview, titleBarColours } from './theme'
import { isAndroid, isNonDesktop, useBackHandler } from './mobile'
import type { Vault, VaultSettings } from './vault'
import { type Lang, LANG, setLanguage, tx } from './i18n.ts'

export type AppearanceSettings = { theme: 'system' | 'light' | 'dark'; colours: string; accent: string; textFont: string; monoFont: string; interfaceFont: string; fontSize: number; readableWidth: boolean; cssTheme: string }
type Settings = AppearanceSettings

const KEY = 'bedrock.appearance' // personal: kept on this computer, not in the vault
export const APPEARANCE_DEFAULTS: Settings = { theme: 'system', colours: '', accent: '', textFont: '', monoFont: '', interfaceFont: '', fontSize: 16, readableWidth: true, cssTheme: '' }
const DEFAULTS = APPEARANCE_DEFAULTS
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

export const getAppearance = () => settings
export const subscribeAppearance = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export function updateAppearance(patch: Partial<Settings>) {
  update(patch)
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
    const barColours = titleBarColours(s.colours, theme === 'dark')
    window.bedrock.setTheme(theme, barColours)
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (metaTheme) metaTheme.content = barColours?.color ?? (theme === 'dark' ? '#18242a' : '#eef2f4')
    root.style.setProperty('--font-text', `${quote(s.textFont)}var(--font-default)`)
    root.style.setProperty('--font-mono', `${quote(s.monoFont)}var(--font-mono-default)`)
    root.style.setProperty('--font-interface', `${quote(s.interfaceFont)}var(--font-default)`)
    // Obsidian themes and plugins style .theme-dark / .theme-light on <body>
    document.body.classList.toggle('theme-dark', theme === 'dark')
    document.body.classList.toggle('theme-light', theme !== 'dark')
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
        <span>{tx("Шрифт интерфейса ")}<Scope /></span>
        <input list="fonts" placeholder={tx("По умолчанию")} value={s.interfaceFont} onChange={(e) => update({ interfaceFont: e.target.value })} />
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
      {!isNonDesktop() && (
        <p className="muted modal-note">{tx("Масштаб интерфейса: Ctrl+колесо мыши, Ctrl+= / Ctrl+− / Ctrl+0 (личная).")}</p>
      )}
      <datalist id="fonts">{FONTS.map((f) => <option key={f} value={f} />)}</datalist>
      <datalist id="mono-fonts">{MONO.map((f) => <option key={f} value={f} />)}</datalist>
    </>
  )
}

type Section = 'appearance' | 'server' | 'snippets' | 'hotkeys' | 'plugins' | 'community' | 'obsidian' | 'browser' | 'updates'

/** Settings: appearance and editor; with `vault` also CSS snippets and core plugins; with `commands` also hotkeys. */
export function Appearance({ onClose, vault, commands, initial }: { onClose: () => void; vault?: Vault; commands?: Command[]; initial?: Section }) {
  const [section, setSection] = useState<Section>(initial ?? 'appearance')
  const [search, setSearch] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  useBackHandler(true, () => (onClose(), true))

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    const q = search.trim().toLowerCase()
    for (const row of root.querySelectorAll<HTMLElement>('.setting')) {
      row.hidden = !!q && !row.textContent!.toLowerCase().includes(q)
    }
  }, [search, section])

  const android = isAndroid()
  const nonDesktop = isNonDesktop()
  const sections: [Section, string][] = [
    ['appearance', tx('Внешний вид и редактор')],
    ['server', tx('Сервер')],
    ...(vault ? ([['snippets', tx('CSS-сниппеты')]] as [Section, string][]) : []),
    ...(commands && !android ? ([['hotkeys', tx('Горячие клавиши')]] as [Section, string][]) : []),
    ...(vault ? ([['plugins', tx('Модули')], ['community', tx('Плагины')], ['obsidian', 'Obsidian']] as [Section, string][]) : []),
    ...(!nonDesktop ? ([['browser', tx('Браузер')], ['updates', tx('Обновления')]] as [Section, string][]) : []),
  ]
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide settings-modal">
        <div className="modal-head">
          <h2>{tx("Настройки")}</h2>
          <input
            className="settings-search"
            placeholder={tx('Поиск по настройкам…')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <nav className="settings-nav">
          {sections.map(([id, label]) => (
            <button key={id} className={section === id ? 'is-on' : ''} onClick={() => setSection(id)}>{label}</button>
          ))}
        </nav>
        <div ref={bodyRef} className="settings-body">
          {section === 'appearance' && (
            <>
              <AppearanceSection />
              <EditorSettingsSection />
              {!nonDesktop && (
                <>
                  <h3>{tx("Орфография")}</h3>
                  <SpellcheckSection />
                </>
              )}
            </>
          )}
          {section === 'server' && <ServerSection vault={vault} />}
          {section === 'snippets' && vault && <SnippetsSection vault={vault} />}
          {section === 'hotkeys' && commands && <HotkeysSettings commands={commands} />}
          {section === 'plugins' && vault && <CorePluginsSection vault={vault} />}
          {section === 'community' && vault && <PluginsSection />}
          {section === 'obsidian' && vault && <ObsidianSection vault={vault} />}
          {section === 'browser' && <BrowserSection />}
          {section === 'updates' && <UpdatesSection />}
        </div>
      </div>
    </div>
  )
}

/** Templates, daily and unique notes, files and links: shared settings, the same for everyone in the vault. */
export function VaultSettingsDialog({ vault, onClose }: { vault: Vault; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useSyncExternalStore(vault.subscribe, () => vault.version)
  useSyncExternalStore(subscribeGithub, githubVersion)
  const s = vault.settings()
  const templates = vault.templates()
  const ghCfg = githubConfig(vault)
  const ghTree = getTreeState(ghCfg)
  const field = (key: keyof VaultSettings, label: string, hint?: string, placeholder?: string) => (
    <label className="setting">
      <span>
        {label} <Scope shared />
        {hint && <small className="muted"> {hint}</small>}
      </span>
      <input
        key={String(s[key])}
        defaultValue={String(s[key])}
        placeholder={placeholder}
        onBlur={(e) => vault.setSetting(key, e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  )
  const template = (key: 'dailyTemplate' | 'uniqueTemplate', label: string) => (
    <label className="setting">
      <span>{label} <Scope shared /></span>
      {/* a path written without ".md" (Obsidian's daily-notes.json, typed by hand) still selects its template */}
      <select value={templates.some((t) => t.path === s[key]) ? s[key] : (templates.find((t) => t.path === `${s[key]}.md`)?.path ?? s[key])} onChange={(e) => vault.setSetting(key, e.target.value)}>
        <option value="">{tx("Без шаблона")}</option>
        {templates.map((t) => <option key={t.id} value={t.path}>{t.path.replace(/\.md$/, '')}</option>)}
      </select>
    </label>
  )
  const now = new Date()
  const [unityRoot, setUnityRoot] = useState<string | null>(null)
  useEffect(() => {
    if (!isNonDesktop()) void window.bedrock.unityRoot().then(setUnityRoot)
  }, [])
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
        <label className="setting">
          <span>{tx("Открывать при запуске")} <Scope shared /></span>
          <input type="checkbox" checked={!!s.dailyOnStartup} onChange={(e) => vault.setSetting('dailyOnStartup', e.target.checked ? '1' : '')} />
        </label>
        <h3>{tx("Уникальные заметки")}</h3>
        {field('uniqueFolder', tx('Папка'), s.uniqueFolder ? undefined : tx('(корень)'))}
        {field('uniqueFormat', tx('Формат имени'), formatDate(now, s.uniqueFormat || 'YYYYMMDDHHmm'))}
        {template('uniqueTemplate', tx('Шаблон'))}
        <h3>{tx("При запуске")}</h3>
        {field('startupFile', tx('Открывать заметку'), tx('путь или имя; пусто — последние открытые'))}
        <h3>{tx("Unity и GitHub")}</h3>
        {field('githubRepo', tx('Репозиторий GitHub'), tx('логин/репозиторий — токен задаётся в Сервер → Админ или GITHUB_TOKEN'), 'user/my-game')}
        {field('githubBranch', tx('Ветка GitHub'), tx('по умолчанию main'), 'main')}
        {field('githubAssetsRoot', tx('Папка ассетов Unity'), tx('например Assets/_Project'), 'Assets/_Project')}
        {ghCfg && (
          <div className="setting gh-conn-row">
            <span className={ghTree?.error ? 'error' : 'muted'}>
              {ghTree?.loading
                ? tx('Подключение к GitHub…')
                : ghTree?.error
                  ? tx('Ошибка GitHub: {0}', ghTree.error)
                  : ghTree?.entries.length
                    ? tx('Подключено: {0} файлов · {1}', ghTree.entries.length, ghTree.sha.slice(0, 7))
                    : tx('Дерево GitHub ещё не загружено')}
            </span>
            <button type="button" disabled={!!ghTree?.loading} onClick={() => void ensureGithubTree(true, ghCfg)}>
              <Icon icon={RefreshCw} size={13} /> {tx('Проверить GitHub')}
            </button>
          </div>
        )}
        {!isNonDesktop() && (
          <div className="setting">
            <span>
              {tx('Локальная папка проекта Unity')} <Scope />
              {unityRoot && <small className="muted"> {unityRoot}</small>}
            </span>
            <button type="button" onClick={() => void window.bedrock.pickUnityRoot().then(setUnityRoot)}>
              {unityRoot ? tx('Изменить…') : tx('Выбрать…')}
            </button>
          </div>
        )}
        <FilesSettingsSection vault={vault} />
      </div>
    </div>
  )
}
