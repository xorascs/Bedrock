// Settings sections shown in the settings dialog (Appearance.tsx): snippets, hotkeys, core plugins, files and browser, updates.
import { Plus, RotateCcw, Trash2, X } from 'lucide'
import { type FormEvent, useEffect, useState, useSyncExternalStore } from 'react'
import type { AccountInfo, AdminGithubStatus, AdminUser, BackgroundSyncStatus, Config, Prefs, UpdateStatus } from '../../preload/index.ts'
import type { Command } from './appContext'
import { CORE_PLUGINS, setPluginOn, useCorePlugins } from './corePlugins'
import { confirmDialog } from './ConfirmDialog'
import { refreshCommunityPlugins } from './communityPlugins'
import { resetGithubCache } from './githubClient'
import { notify } from './notice'
import { restartObsidianBridge } from './obsidianSync'
import { refreshObsidianThemes } from './obsidianTheme'
import { conflicts, displayHotkey, getOverrides, hotkeyFromEvent, hotkeysOf, normalizeHotkey, setHotkeys, subscribeHotkeys } from './hotkeys'
import { AvatarImg } from './Explorer'
import { Icon } from './Icon'
import { renameSnippet, setSnippetEnabled, snippetMap, useEnabledSnippets, useSnippetMap } from './snippets'
import { userStyle, type Vault } from './vault'
import './settings.css'
import { tx } from './i18n.ts'

/** Small label: who a setting applies to. */
export function Scope({ shared }: { shared?: boolean }) {
  return <span className={`scope${shared ? ' shared' : ''}`}>{shared ? tx('общая для хранилища') : tx('личная')}</span>
}

type PrefsState = Prefs & { languages: string[] }
/** Personal settings kept by the main process. */
export function usePrefs(): [PrefsState | null, (patch: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<PrefsState | null>(null)
  useEffect(() => void window.bedrock.getPrefs().then(setPrefs), [])
  return [prefs, (patch) => void window.bedrock.setPrefs(patch).then(setPrefs)]
}

// ---------- CSS snippets ----------

export function SnippetsSection({ vault }: { vault: Vault }) {
  const snippets = useSnippetMap(vault)
  const enabled = useEnabledSnippets(vault.vaultId)
  const names = Object.keys(snippets).sort((a, b) => a.localeCompare(b))
  const [selected, setSelected] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const current = selected !== null && selected in snippets ? selected : null

  useEffect(() => setDraft(current ? snippets[current] : ''), [current]) // not on every colleague's keystroke: that would reset the cursor

  const create = () => {
    let name = tx('Сниппет')
    for (let i = 2; name in snippets; i++) name = tx("Сниппет {0}", i)
    snippetMap(vault).set(name, tx('/* CSS, например: */\n.markdown-body h1 { color: var(--accent-text); }\n'))
    setSnippetEnabled(vault.vaultId, name, true)
    setSelected(name)
  }
  const save = () => current && draft !== snippets[current] && snippetMap(vault).set(current, draft)

  return (
    <>
      <p className="muted modal-note">{tx("Сниппеты общие: их видят и правят все участники. Включает каждый для себя.")}</p>
      {names.map((name) => (
        <div key={name} className={`setting snippet-row${name === current ? ' selected' : ''}`}>
          <span>
            <input
              className="snippet-name"
              key={name}
              defaultValue={name}
              aria-label={tx("Имя сниппета")}
              onFocus={() => setSelected(name)}
              onBlur={(e) => {
                if (e.target.value.trim() !== name && !renameSnippet(vault, name, e.target.value)) e.target.value = name
                else setSelected(e.target.value.trim())
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <Scope shared />
          </span>
          <span className="row-actions">
            <button className="icon-btn" title={tx("Править")} onClick={() => setSelected(name === current ? null : name)}>CSS</button>
            <button
              className="icon-btn"
              title={tx("Удалить для всех")}
              aria-label={tx("Удалить")}
              onClick={() =>
                void confirmDialog({
                  title: tx('Удалить сниппет?'),
                  message: tx("Удалить сниппет «{0}» у всех участников?", name),
                  confirmLabel: tx('Удалить'),
                  danger: true,
                }).then((ok) => ok && snippetMap(vault).delete(name))
              }
            >
              <Icon icon={Trash2} />
            </button>
            <label title={tx("Включить для себя (личная)")}>
              <input type="checkbox" checked={enabled.includes(name)} onChange={(e) => setSnippetEnabled(vault.vaultId, name, e.target.checked)} />
            </label>
          </span>
        </div>
      ))}
      {current && (
        <textarea className="snippet-css" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save} aria-label={tx("CSS сниппета {0}", current)} />
      )}
      <button className="secondary" onClick={create}>
        <Icon icon={Plus} />{tx(" Новый сниппет")}
      </button>
    </>
  )
}

// ---------- hotkeys ----------

export function HotkeysSettings({ commands }: { commands: Command[] }) {
  const overrides = useSyncExternalStore(subscribeHotkeys, getOverrides)
  const [filter, setFilter] = useState('')
  const [preset, setPreset] = useState<'all' | 'assigned' | 'custom' | 'conflicts'>('all')
  const [capturingFilter, setCapturingFilter] = useState(false)
  const [recording, setRecording] = useState<string | null>(null)
  const clash = conflicts(commands, overrides)
  const mac = window.bedrock.platform === 'darwin'

  useEffect(() => {
    if (!recording && !capturingFilter) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') {
        setRecording(null)
        setCapturingFilter(false)
        return
      }
      const key = hotkeyFromEvent(e)
      if (!key) return // a modifier alone: wait for the key
      if (capturingFilter) {
        setFilter(displayHotkey(key, mac))
        setCapturingFilter(false)
        return
      }
      const cmd = commands.find((c) => c.id === recording)
      if (cmd) setHotkeys(cmd.id, [...hotkeysOf(cmd, getOverrides()), key])
      setRecording(null)
    }
    window.addEventListener('keydown', onKey, true) // before the app's own shortcuts
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, capturingFilter, commands, mac])

  const q = filter.trim().toLowerCase()
  const shown = commands.filter((c) => {
    const keys = hotkeysOf(c, overrides)
    if (preset === 'assigned' && !keys.length) return false
    if (preset === 'custom' && !overrides[c.id]) return false
    if (preset === 'conflicts' && !keys.some((k) => (clash.get(k)?.length ?? 0) > 1)) return false
    return !q || c.label.toLowerCase().includes(q) || keys.some((k) => displayHotkey(k, mac).toLowerCase().includes(q))
  })
  return (
    <>
      <div className="hotkey-toolbar">
        <input className="hotkey-filter" placeholder={tx("Найти команду или сочетание")} value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
        <button className={capturingFilter ? 'btn-primary' : ''} title={tx('Нажмите, чтобы отфильтровать по нажатию клавиши')} onClick={() => setCapturingFilter(!capturingFilter)}>
          {capturingFilter ? tx('Нажмите клавишу…') : tx('По клавише')}
        </button>
      </div>
      <div className="hotkey-presets">
        {([
          ['all', tx('Все')],
          ['assigned', tx('Назначенные')],
          ['custom', tx('Изменённые')],
          ['conflicts', tx('Конфликты')],
        ] as const).map(([id, label]) => (
          <button key={id} className={`pill-btn${preset === id ? ' is-on' : ''}`} onClick={() => setPreset(id)}>{label}</button>
        ))}
      </div>
      <div className="hotkey-list">
        {shown.map((c) => {
          const keys = hotkeysOf(c, overrides)
          const changed = !!overrides[c.id]
          return (
            <div key={c.id} className="setting hotkey-row">
              <span>{c.label}</span>
              <span className="row-actions">
                {keys.map((k) => {
                  const others = (clash.get(k) ?? []).filter((id) => id !== c.id).map((id) => commands.find((x) => x.id === id)?.label)
                  return (
                    <span key={k} className={`hotkey-chip${others.length ? ' conflict' : ''}`} title={others.length ? tx("Также у: {0}", others.join(', ')) : undefined}>
                      {displayHotkey(k, mac)}
                      <button aria-label={tx("Убрать {0}", displayHotkey(k, mac))} onClick={() => setHotkeys(c.id, keys.filter((x) => x !== k))}>
                        <Icon icon={X} size={12} />
                      </button>
                    </span>
                  )
                })}
                {recording === c.id ? (
                  <span className="hotkey-chip recording">{tx("Нажмите сочетание… (Esc — отмена)")}</span>
                ) : (
                  <button className="icon-btn" title={tx("Добавить сочетание")} aria-label={tx("Добавить сочетание")} onClick={() => setRecording(c.id)}>
                    <Icon icon={Plus} />
                  </button>
                )}
                {changed && (
                  <button className="icon-btn" title={tx("Вернуть по умолчанию")} aria-label={tx("Вернуть по умолчанию")} onClick={() => setHotkeys(c.id, null)}>
                    <Icon icon={RotateCcw} />
                  </button>
                )}
              </span>
            </div>
          )
        })}
      </div>
    </>
  )
}

// ---------- core plugins ----------

export function CorePluginsSection({ vault }: { vault: Vault }) {
  const on = useCorePlugins(vault)
  return (
    <>
      <p className="muted modal-note">{tx("Выключенная функция скрывается у всех участников хранилища.")}</p>
      {CORE_PLUGINS.map((p) => (
        <label key={p.id} className="setting">
          <span>
            {p.label} <Scope shared />
          </span>
          <input type="checkbox" checked={on(p.id)} onChange={(e) => setPluginOn(vault, p.id, e.target.checked)} />
        </label>
      ))}
    </>
  )
}

// ---------- spellcheck, files, browser ----------

const LANGUAGE_NAMES: Record<string, string> = { ru: tx('Русский'), 'en-US': 'English (US)', 'en-GB': 'English (UK)', de: 'Deutsch', 'de-DE': 'Deutsch', fr: 'Français', 'fr-FR': 'Français', uk: tx('Українська'), es: 'Español', 'es-ES': 'Español', it: 'Italiano', 'it-IT': 'Italiano', pl: 'Polski' }
const OFFERED = ['ru', 'en-US', 'en-GB', 'de', 'de-DE', 'fr', 'fr-FR', 'uk', 'es', 'es-ES', 'it', 'it-IT', 'pl']

export function SpellcheckSection() {
  const [prefs, setPrefs] = usePrefs()
  if (!prefs) return null
  const langs = OFFERED.filter((l) => prefs.languages.includes(l))
  if (window.bedrock.platform === 'darwin') return <p className="muted modal-note">{tx("Языки проверки орфографии macOS выбирает сама.")}</p>
  return (
    <div className="setting setting-top">
      <span>
        {tx("Проверка орфографии ")}<Scope />
        <small className="muted">{tx("Подсказки — правой кнопкой по подчёркнутому слову")}</small>
      </span>
      <span className="lang-list">
        {langs.map((l) => (
          <label key={l}>
            <input
              type="checkbox"
              checked={prefs.spellcheck.includes(l)}
              onChange={(e) => setPrefs({ spellcheck: e.target.checked ? [...prefs.spellcheck, l] : prefs.spellcheck.filter((x) => x !== l) })}
            />
            {LANGUAGE_NAMES[l] ?? l}
          </label>
        ))}
      </span>
    </div>
  )
}

export function BrowserSection() {
  const [prefs, setPrefs] = usePrefs()
  if (!prefs) return null
  return (
    <>
      <label className="setting">
        <span>
          {tx("Открывать внешние ссылки во встроенном браузере ")}<Scope />
        </span>
        <input type="checkbox" checked={prefs.linksInViewer} onChange={(e) => setPrefs({ linksInViewer: e.target.checked })} />
      </label>
    </>
  )
}

// ---------- updates ----------

export function updateText(s: UpdateStatus): string {
  switch (s.state) {
    case 'off':
      return tx('Обновления выключены')
    case 'checking':
      return tx('Проверка…')
    case 'latest':
      return tx('Установлена последняя версия')
    case 'downloading':
      return tx("Загрузка версии {0}: {1}%", s.version ?? '', s.percent)
    case 'ready':
      return tx("Версия {0} загружена", s.version)
    case 'error':
      return tx("Ошибка: {0}", s.message)
  }
}

export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    void window.bedrock.getUpdateStatus().then(setStatus)
    return window.bedrock.onUpdate(setStatus)
  }, [])
  return status
}

export function UpdatesSection() {
  const [prefs, setPrefs] = usePrefs()
  const status = useUpdateStatus()
  if (!prefs) return null
  return (
    <>
      <label className="setting">
        <span>
          {tx("Автообновление с GitHub Releases ")}<Scope />
          <small className="muted">{tx("Обновления загружаются с github.com/xorascs/Bedrock. Ваши серверы, хранилища и ключи доступа не затрагиваются.")}</small>
        </span>
        <input type="checkbox" checked={prefs.autoUpdate} onChange={(e) => setPrefs({ autoUpdate: e.target.checked })} />
      </label>
      <div className="setting">
        <span className="muted">{status ? updateText(status) : ''}</span>
        {status?.state === 'ready' ? (
          <button className="btn-primary" onClick={() => void window.bedrock.installUpdate()}>{tx("Перезапустить и обновить")}</button>
        ) : (
          <button className="secondary" disabled={!prefs.autoUpdate || status?.state === 'checking'} onClick={() => void window.bedrock.checkUpdates()}>
            {tx("Проверить сейчас")}
          </button>
        )}
      </div>
    </>
  )
}

/** A strip for the status bar or above the workspace when an update is downloaded. */
export function UpdateBanner() {
  const status = useUpdateStatus()
  if (status?.state !== 'ready') return null
  return (
    <div className="update-banner">
      {tx("Загружена версия ")}{status.version}.
      <button className="btn-primary" onClick={() => void window.bedrock.installUpdate()}>{tx("Перезапустить и обновить")}</button>
    </div>
  )
}

export const updateCommands = (): Command[] => [
  { id: 'check-updates', label: tx('Проверить обновления'), run: () => void window.bedrock.checkUpdates() },
  { id: 'install-update', label: tx('Перезапустить и обновить'), run: () => void window.bedrock.installUpdate() },
]

// ---------- Server: connection, Google account, idle sign-out ----------

const IDLE_DAYS: [number, string][] = [[1, tx('1 день')], [7, tx('7 дней')], [14, tx('14 дней')], [30, tx('30 дней')], [0, tx('Никогда')]]
const BG_SYNC_INTERVALS: [number, string][] = [
  [0, tx('Выключено')],
  [15, tx('Каждые 15 минут')],
  [30, tx('Каждые 30 минут')],
  [60, tx('Каждый час')],
  [360, tx('Каждые 6 часов')],
]

/** Where this vault syncs and as whom. Any server running Bedrock's server/ works: the team's or your own. */
export function ServerSection({ vault }: { vault?: Vault } = {}) {
  const [prefs, setPrefs] = usePrefs()
  const [account, setAccount] = useState<AccountInfo | null>(null)
  const [form, setForm] = useState<Config | null>(null)
  const [forgetKey, setForgetKey] = useState(false)
  const [status, setStatus] = useState('')
  const [transferBusy, setTransferBusy] = useState<'export' | 'import' | null>(null)
  const [transferMsg, setTransferMsg] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [bgSync, setBgSync] = useState<BackgroundSyncStatus | null>(null)
  const [inboxDraft, setInboxDraft] = useState('Inbox.md')
  useEffect(() => {
    void window.bedrock.getAccount().then(setAccount)
    void window.bedrock.getConfig().then((c) => setForm(c && { ...c, accessKey: '' }))
    void window.bedrock.checkServer().then((who) => setIsAdmin(typeof who !== 'string' && !!who.isAdmin))
    if (window.bedrock.platform === 'android') {
      void window.bedrock.getBackgroundSyncStatus().then((s) => {
        setBgSync(s)
        setInboxDraft(s.inboxPath || 'Inbox.md')
      }).catch(() => {})
    }
  }, [])
  const updateBgSync = async (patch: Partial<Pick<BackgroundSyncStatus, 'intervalMinutes' | 'wifiOnly' | 'inboxPath'>>) => {
    const s = vault?.settings()
    const next = await window.bedrock.configureBackgroundSync({
      ...patch,
      ...(s ? { dailyFolder: s.dailyFolder, dailyFormat: s.dailyFormat } : {}),
    })
    setBgSync(next)
    setInboxDraft(next.inboxPath)
  }
  const field = (key: 'serverUrl' | 'vaultId' | 'userName' | 'accessKey') => ({
    value: form?.[key] ?? '',
    onChange: (e: { target: { value: string } }) => form && setForm({ ...form, [key]: e.target.value }),
  })
  async function check() {
    setStatus(tx('Проверка…'))
    const who = await window.bedrock.checkServer()
    if (typeof who === 'string') return setStatus(tx(who))
    // the sign-in check takes another network path than the sync socket (a VPN's system proxy may drop only the socket)
    if (vault && vault.client.status !== 'online' && !(await vault.probeSocket())) {
      return setStatus(tx('Вход есть ({0}), но синхронизация не подключается: проверьте VPN или прокси', who.name))
    }
    setStatus(`${tx('Подключено как ')}${who.name}${who.readOnly ? tx(' (только чтение)') : ''}`)
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!form) return
    const problem = await window.bedrock.setConfig({ ...form, forgetKey })
    if (problem) setStatus(tx(problem))
    else void window.bedrock.reload()
  }
  async function signIn() {
    setStatus(tx('Продолжите в браузере…'))
    const problem = await window.bedrock.signIn()
    if (problem) setStatus(tx(problem)) // on success the main process reloads the window
  }
  async function exportFolder() {
    if (!vault || transferBusy) return
    setTransferBusy('export')
    setTransferMsg(tx('Экспорт…'))
    try {
      await vault.saveAll()
      const res = await window.bedrock.exportVault()
      if (res.cancelled) return void setTransferMsg('')
      const msg = res.skipped ? tx('Экспортировано файлов: {0} (пропущено: {1})', res.exported, res.skipped) : tx('Экспортировано файлов: {0}', res.exported)
      setTransferMsg(msg)
      notify(msg, 'info')
    } catch (e) {
      const msg = (e as Error).message || tx('Не удалось экспортировать хранилище')
      setTransferMsg(msg)
      notify(msg)
    } finally {
      setTransferBusy(null)
    }
  }
  async function importFolder() {
    if (!vault || transferBusy) return
    const ok = await confirmDialog({
      title: tx('Импортировать папку в хранилище?'),
      message: tx('Заметки, вложения и разрешённые файлы .obsidian из выбранной папки будут скопированы в текущее хранилище и синхронизируются с командой. Одноимённые файлы перезапишутся.'),
      confirmLabel: tx('Выбрать папку'),
    })
    if (!ok) return
    setTransferBusy('import')
    setTransferMsg(tx('Импорт…'))
    try {
      await vault.saveAll()
      const res = await window.bedrock.importVault(!!vault.settings().showAllFiles)
      if (res.cancelled) return void setTransferMsg('')
      await vault.rebuild()
      if (res.obsidian > 0) {
        restartObsidianBridge()
        refreshObsidianThemes()
        refreshCommunityPlugins()
      }
      const msg = res.obsidian
        ? tx('Импортировано файлов: {0}, из .obsidian: {1}', res.imported, res.obsidian)
        : tx('Импортировано файлов: {0}', res.imported)
      setTransferMsg(msg)
      notify(msg, 'info')
    } catch (e) {
      const msg = (e as Error).message || tx('Не удалось импортировать папку')
      setTransferMsg(msg)
      notify(msg)
    } finally {
      setTransferBusy(null)
    }
  }
  if (!prefs || !account) return null
  return (
    <>
      <h3>{tx('Аккаунт')} <Scope /></h3>
      {account.account ? (
        <div className="setting">
          <span className="account-chip">
            <AvatarImg
              name={account.account.name || account.account.email}
              color={userStyle(account.account.name || account.account.email).color}
              picture={account.account.picture}
              className="history-avatar"
            />
            <span>
              <strong>{account.account.name || account.account.email}</strong>{' '}
              <small className="muted">{account.account.email}</small>
            </span>
          </span>
          <button className="secondary" onClick={() => void window.bedrock.signOut()}>{tx('Выйти')}</button>
        </div>
      ) : account.available ? (
        <div className="setting">
          <span className="muted">{tx('Не выполнен вход через Google')}</span>
          <button className="secondary" onClick={signIn}>{tx('Войти через Google')}</button>
        </div>
      ) : null}
      {account.available && (
        <label className="setting">
          <span>{tx('Выходить из аккаунта, если приложением не пользовались')}</span>
          <select value={prefs.idleDays} onChange={(e) => setPrefs({ idleDays: Number(e.target.value) })}>
            {IDLE_DAYS.map(([days, label]) => <option key={days} value={days}>{label}</option>)}
          </select>
        </label>
      )}
      {window.bedrock.platform === 'android' && (
        <>
          <label className="setting">
            <span>{tx('Скачивать вложения коллег')}</span>
            <select value={prefs.attachments ?? 'wifi'} onChange={(e) => setPrefs({ attachments: e.target.value as 'all' | 'wifi' | 'demand' })}>
              <option value="all">{tx('Всегда')}</option>
              <option value="wifi">{tx('Только по Wi-Fi')}</option>
              <option value="demand">{tx('Только открытые')}</option>
            </select>
          </label>
          {vault && (
            <>
              <h3>{tx('Локальная копия (папка телефона)')}</h3>
              <div className="setting setting-block">
                <span>
                  {tx('Экспорт и импорт хранилища')}
                  <small className="muted">
                    {tx('Ручной перенос заметок, вложений и .obsidian в обычную папку Android (SAF) — для резервных копий, Obsidian или переноса тем и плагинов.')}
                  </small>
                </span>
                <div className="transfer-actions">
                  <button type="button" className="secondary" disabled={!!transferBusy} onClick={() => void exportFolder()}>
                    {transferBusy === 'export' ? tx('Экспорт…') : tx('Экспорт в папку…')}
                  </button>
                  <button type="button" className="secondary" disabled={!!transferBusy} onClick={() => void importFolder()}>
                    {transferBusy === 'import' ? tx('Импорт…') : tx('Импорт из папки…')}
                  </button>
                </div>
                {transferMsg && <small className="muted">{transferMsg}</small>}
              </div>
              {bgSync && (
                <>
                  <h3>{tx('Виджет и фоновая синхронизация')}</h3>
                  <label className="setting">
                    <span>
                      {tx('Фоновая синхронизация (WorkManager)')}
                      <small className="muted">{tx('Отправляет заметки из виджета на сервер и проверяет связь в фоне')}</small>
                    </span>
                    <select value={bgSync.intervalMinutes} onChange={(e) => void updateBgSync({ intervalMinutes: Number(e.target.value) })}>
                      {BG_SYNC_INTERVALS.map(([m, label]) => (
                        <option key={m} value={m}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="setting">
                    <span>{tx('Фоновая синхронизация только по Wi-Fi')}</span>
                    <input type="checkbox" checked={bgSync.wifiOnly} onChange={(e) => void updateBgSync({ wifiOnly: e.target.checked })} />
                  </label>
                  <label className="setting">
                    <span>
                      {tx('Заметка Inbox для виджета')}
                      <small className="muted">{tx('Куда сохраняются быстрые заметки, если не выбран «Сегодня»')}</small>
                    </span>
                    <input
                      value={inboxDraft}
                      placeholder="Inbox.md"
                      onChange={(e) => setInboxDraft(e.target.value)}
                      onBlur={() => void updateBgSync({ inboxPath: inboxDraft })}
                    />
                  </label>
                  <div className="setting">
                    <span className="muted">
                      {bgSync.pending > 0 ? tx('В очереди виджета: {0}', bgSync.pending) : tx('Очередь виджета пуста')}
                      {bgSync.lastSyncAt > 0 ? ` · ${new Date(bgSync.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${bgSync.lastSyncStatus})` : ''}
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        void window.bedrock
                          .triggerBackgroundSync()
                          .then(() => notify(tx('Фоновая синхронизация запущена'), 'info'))
                          .then(() => window.bedrock.getBackgroundSyncStatus().then(setBgSync))
                      }
                    >
                      {tx('Синхронизировать сейчас')}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {window.bedrock.platform === 'web' && (
        <>
          <h3>{tx('Веб-версия и кэш браузера')}</h3>
          <div className="setting">
            <span>
              {tx('Локальный кэш браузера (IndexedDB и Cache API)')}
              <small className="muted">
                {tx('Снимки Yjs хранятся локально для быстрой дельта-синхронизации, вложения загружаются по требованию, а WebSocket ставится на паузу через 5 минут в фоне.')}
              </small>
            </span>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                void confirmDialog({
                  title: tx('Очистить данные браузера и выйти?'),
                  message: tx('Локальный кэш заметок (IndexedDB), кэш вложений (Cache API) и ключи сессии будут полностью удалены с этого устройства. На сервере данные останутся.'),
                  confirmLabel: tx('Очистить и выйти'),
                  danger: true,
                }).then((ok) => ok && void window.bedrock.signOut())
              }
            >
              {tx('Очистить кэш и выйти')}
            </button>
          </div>
        </>
      )}
      {form && (
        <form className="settings-form" onSubmit={save}>
          <h3>{tx('Подключение')} <Scope /></h3>
          <label className="setting">
            <span>{tx('Адрес сервера')}<small className="muted">{tx('свой сервер: разверните папку server/ из репозитория Bedrock (README → «Свой сервер»)')}</small></span>
            <input {...field('serverUrl')} required />
          </label>
          <label className="setting"><span>{tx('Хранилище на сервере')}</span><input {...field('vaultId')} required /></label>
          <label className="setting"><span>{tx('Ваше имя')}<small className="muted">{tx('видят соавторы рядом с курсором')}</small></span><input {...field('userName')} required /></label>
          <label className="setting">
            <span>
              {tx('Ключ доступа')}
              <small className="muted">{form.hasAccessKey ? tx('сохранён; пустое поле не меняет его') : tx('не нужен при входе через Google')}</small>
            </span>
            <input {...field('accessKey')} type="password" autoComplete="off" />
          </label>
          {form.hasAccessKey && account.available && (
            <label className="setting">
              <span>{tx('Забыть ключ и входить через Google')}</span>
              <input type="checkbox" checked={forgetKey} onChange={(e) => setForgetKey(e.target.checked)} />
            </label>
          )}
          <div className="setting">
            <span className="muted">{status}</span>
            <span>
              <button type="button" className="secondary" onClick={check}>{tx('Проверить')}</button>{' '}
              <button type="submit" className="btn-primary">{tx('Сохранить и переподключиться')}</button>
            </span>
          </div>
        </form>
      )}
      {isAdmin && <AdminAccessSection />}
    </>
  )
}

/** Server owner panel: grant and revoke Google access on this server without CLI. */
function AdminAccessSection() {
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [vaults, setVaults] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ghStatus, setGhStatus] = useState<AdminGithubStatus | null>(null)
  const [ghToken, setGhToken] = useState('')
  const [ghRepos, setGhRepos] = useState('')
  const [ghBusy, setGhBusy] = useState(false)

  const load = async () => {
    const [res, gh] = await Promise.all([window.bedrock.adminListUsers(), window.bedrock.adminGetGithub()])
    if (typeof res === 'string') notify(tx(res))
    else setUsers(res.users)
    if (typeof gh !== 'string') {
      setGhStatus(gh)
      setGhRepos((prev) => prev || gh.allowedRepos)
    }
  }
  useEffect(() => void load(), [])

  async function add(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    const err = await window.bedrock.adminAddUser({ email: email.trim(), name: name.trim(), readOnly, vaults: vaults.trim() })
    setBusy(false)
    if (err) return void notify(tx(err))
    setEmail('')
    setName('')
    setVaults('')
    setReadOnly(false)
    notify(tx('Доступ выдан'), 'info')
    await load()
  }

  async function remove(u: AdminUser) {
    const ok = await confirmDialog({
      title: tx('Забрать доступ?'),
      message: tx('Забрать доступ у «{0}» ({1})? После переподключения вход на сервер закроется.', u.name, u.email),
      confirmLabel: tx('Забрать'),
      danger: true,
    })
    if (!ok) return
    const err = await window.bedrock.adminRemoveUser(u.email)
    if (err) return void notify(tx(err))
    notify(tx('Доступ закрыт'), 'info')
    await load()
  }

  return (
    <div className="admin-section">
      <h3>{tx('Управление доступом (Админ)')} <span className="scope shared">{tx('сервер')}</span></h3>
      <p className="muted modal-note">{tx('Если ваш Google OAuth в режиме Testing, добавьте email также в Google Cloud → Audience → Test users.')}</p>
      <div className="admin-list">
        {users === null ? (
          <p className="muted">{tx('Загрузка…')}</p>
        ) : !users.length ? (
          <p className="muted">{tx('Пока нет добавленных пользователей')}</p>
        ) : (
          users.map((u) => (
            <div key={`${u.source}:${u.email}`} className="setting admin-user">
              <span>
                <strong>{u.name}</strong> <span className="muted">{u.email}</span>
                {u.readOnly && <span className="scope">{tx('только чтение')}</span>}
                {u.vaults.length > 0 && <span className="scope">{u.vaults.join(', ')}</span>}
                {u.source === 'secret' && <span className="scope">{tx('секрет')}</span>}
              </span>
              {u.source === 'panel' && (
                <button type="button" className="icon-btn" title={tx('Забрать доступ')} aria-label={tx('Забрать доступ')} onClick={() => void remove(u)}>
                  <Icon icon={Trash2} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
      <form className="admin-add" onSubmit={add}>
        <div className="admin-grid">
          <input type="email" placeholder={tx('Google email')} value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input placeholder={tx('Имя (необязательно)')} value={name} onChange={(e) => setName(e.target.value)} />
          <input placeholder={tx('Хранилища (пусто = все)')} value={vaults} onChange={(e) => setVaults(e.target.value)} />
        </div>
        <div className="setting">
          <label className="admin-check">
            <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
            {tx('Только чтение')}
          </label>
          <button type="submit" className="btn-primary" disabled={busy}>
            <Icon icon={Plus} /> {tx('Выдать доступ')}
          </button>
        </div>
      </form>

      <div className="admin-sub">
        <h3>
          {tx('GitHub для Unity (Админ)')} <span className="scope shared">{tx('сервер')}</span>
          {ghStatus && (
            <span className="scope">
              {ghStatus.source === 'secret'
                ? tx('секрет Worker')
                : ghStatus.source === 'panel'
                  ? tx('настроен')
                  : tx('не задан')}
            </span>
          )}
        </h3>
        <p className="muted modal-note">
          {ghStatus?.secretConfigured
            ? tx('На сервере задан секрет GITHUB_TOKEN — он имеет приоритет над токеном из админ-панели.')
            : tx('Токен сохраняется только на сервере и никогда не передаётся пользователям.')}
        </p>
        <form
          className="admin-add"
          onSubmit={async (e) => {
            e.preventDefault()
            setGhBusy(true)
            const err = await window.bedrock.adminSetGithub({
              ...(ghToken.trim() ? { token: ghToken.trim() } : {}),
              allowedRepos: ghRepos.trim(),
            })
            setGhBusy(false)
            if (err) return void notify(tx(err))
            setGhToken('')
            resetGithubCache()
            notify(tx('GitHub токен сохранён на сервере'), 'info')
            await load()
          }}
        >
          <div className="admin-grid-2">
            <input
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={
                ghStatus?.source === 'panel'
                  ? tx('Новый GitHub PAT (пусто — оставить текущий)')
                  : 'GitHub PAT (github_pat_…)'
              }
              value={ghToken}
              onChange={(e) => setGhToken(e.target.value)}
            />
            <input
              spellCheck={false}
              placeholder={tx('Разрешённые репо: owner/repo, owner/*')}
              value={ghRepos}
              onChange={(e) => setGhRepos(e.target.value)}
              required
            />
          </div>
          <div className="setting">
            <span className="muted">
              {ghStatus?.source === 'panel' && ghStatus.allowedRepos ? `${tx('Сейчас:')} ${ghStatus.allowedRepos}` : ''}
            </span>
            <span className="admin-actions">
              {ghStatus?.source === 'panel' && (
                <button
                  type="button"
                  className="secondary"
                  disabled={ghBusy}
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: tx('Удалить GitHub токен?'),
                      message: tx('Токен будет удалён с сервера. Приватные репозитории перестанут открываться.'),
                      confirmLabel: tx('Удалить'),
                      danger: true,
                    })
                    if (!ok) return
                    setGhBusy(true)
                    const err = await window.bedrock.adminClearGithub()
                    setGhBusy(false)
                    if (err) return void notify(tx(err))
                    setGhToken('')
                    setGhRepos('')
                    resetGithubCache()
                    notify(tx('GitHub токен удалён с сервера'), 'info')
                    await load()
                  }}
                >
                  <Icon icon={Trash2} /> {tx('Удалить')}
                </button>
              )}
              <button type="submit" className="btn-primary" disabled={ghBusy}>
                {ghBusy ? tx('Сохранение…') : tx('Сохранить токен на сервере')}
              </button>
            </span>
          </div>
        </form>
      </div>
    </div>
  )
}
