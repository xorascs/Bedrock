import { openSearchPanel } from '@codemirror/search'
import { EditorView } from '@codemirror/view'
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { AccountInfo, Config, SharedContent } from '../../preload/index.ts'
import { Appearance, useAppearance, VaultSettingsDialog } from './Appearance'
import { type MenuItem, showContextMenu } from './ContextMenu'
import { EditorToolbar } from './EditorToolbar'
import { HoverPreview } from './HoverPreview'
import { mountEmbed } from './Embeds'
import { mediaElement, setLinkOpener, setWidgetMounter } from './markdown'
import type { AppCtx, Command } from './appContext'
import { type Action, ActionsBar, type Panel, SidebarTabs, VaultPanel } from './Sidebars'
import { movePanel, normalizeSides, type Sides } from './sideLayout'
import { LayoutView, TabBar, type Tabs, TabSwitcher, usePanes, type View } from './Tabs'
import { classifyDrawerSwipe, formatQuickCaptureEntry, formatSharedNote, isAndroid, isNonDesktop, isWeb, sanitizeInboxPath, useBackHandler, useIsMobile, useKeyboardOpen } from './mobile'
import { fillTemplate, formatDate, parseDateName } from './templates'
import { Editor } from './Editor'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { Notices } from './Notices'
import { DEFAULT_SERVER } from './defaultServer'
import { useCorePlugins, type CorePluginId } from './corePlugins'
import { exportPdfCommand } from './ExportPdf'
import { displayHotkey, getOverrides, hotkeysOf, matchCommand } from './hotkeys'
import { UpdateBanner, updateCommands } from './Settings'
import { useSnippets } from './snippets'
import { callbackUrl, type PaneType, parseUri, windowMode, writesVault } from './uri'
import { ManageVaults, VaultSwitcher } from './VaultSwitcher'
import { WebViewer, webTitles } from './WebViewer'
import { OutsideFileView } from './OutsideFileView'
import { collabCommands, collabPanels, FollowIndicator } from './Collab'
import { toggleFollow, useFollowing } from './follow'
import { startCollab, subscribeUnread, unread } from './mentions'
import { pluginCommands, pluginRibbon, startPlugins } from './plugins'
import { startCommunityPlugins } from './communityPlugins'
import { bedrockCommand } from './obsidianConfig'
import { startObsidianBridge } from './obsidianSync'
import { useObsidianTheme } from './obsidianTheme'
import { PluginStatusItems, pluginSidePanels, usePlugins } from './PluginsSettings'
import { FootnotesView, Slides } from './Slides'
import { audioCommands, RecordingIndicator } from './AudioRecorder'
import { vaultLinkHost } from './linkHost'
import { addInternalLink, insertCallout, insertTable, markdownCommands } from './markdownCommands'
import { composerCommands } from './NoteComposer'
import { OutlineView, RenameHeadingDialog } from './OutlineView'
import { PropertiesView } from './PropertiesView'
import { bindPropertyTypes, localDate } from './propertyTypes'
import { onRenderChange } from './renderSettings'
import { renderQueryBlock, searchCommands, SearchView } from './SearchView'
import { TagsView } from './TagsView'
import { countCharacters, countWords } from './wordCount'
import { registerCodeBlock } from './markdown'
import { setCalcResolver } from './bases/calc'
import { explorerCommands, MoveDialog, OtherFileView, removeOrphans } from './Explorer'
import { getEditorSettings, useEditorSettings } from './editorSettings'
import { foldCommands } from './folding'
import { Graph } from './Graph'
import { HistoryDialog } from './History'
import { PublishDialog } from './PublishDialog'
import { displayName, findSubpathLine, type GraphNode, headings, splitTarget } from './links'
import { applyEditorFormat, type EditorFormat, type LinkHost } from './livePreview'
import { applyTemplateProperties, propertyCount, readFrontmatter, setPropertyHooks } from './properties'
import { PdfViewer } from './PdfViewer'
import { Palette, rememberRecent, switcherItems } from './Palette'
import { Avatars, Backlinks, BookmarksPanel, FileTree, OutgoingLinks, TrashPanel } from './Panels'
import { Reader } from './Reader'
import { GddDriftBar } from './GddDriftBar'
import { bindGithubVault, ensureGithubTree, githubConfig, openUnityPreview, setBalancePrOpener, setUnityPreviewOpener } from './githubClient'
import { GithubIssueDialog } from './GithubIssueDialog'
import { GithubPrDialog } from './GithubPrDialog'
import { UnityAuditPanel } from './UnityAuditPanel'
import { UnityFileModal } from './UnityFileModal'
import { ArrowLeft, ArrowRight, BookOpen, Bookmark, CalendarDays, CircleDot, Clock, Code, Command as CommandIcon, Copy, EllipsisVertical, ExternalLink, FilePlus, Folder, FolderInput, GitBranch, Hash, History, LayoutDashboard, LayoutGrid, Link2, ListTree, Mic, Minus, Superscript, Tags, PanelLeft, PanelRight, Pencil, PencilLine, Presentation, Search, Settings2, Shuffle, Sparkles, Square, Table, Trash2, Waypoints, X } from 'lucide'
import { Icon } from './Icon'
import { BaseFile } from './BaseView'
import { CanvasView } from './CanvasView'
import { docKind, type DocKind, fileUrl, mediaKind, Vault } from './vault'
import { LOCALE, tx } from './i18n.ts'

export function App() {
  useAppearance()
  useIsMobile()
  const [config, setConfig] = useState<Config | null>()
  const [account, setAccount] = useState<AccountInfo>()
  useEffect(() => {
    void window.bedrock.getConfig().then(setConfig)
    void window.bedrock.getAccount().then(setAccount)
  }, [])
  // "Connect with an access key" instead of Google: the old connection form.
  const [withKey, setWithKey] = useState(false)
  const [mode] = useState(() => windowMode(location.hash))
  if (mode.kind === 'file') {
    // a .md opened from outside the vault: just that file, no sync
    return (
      <>
        <TitleBar subtitle={mode.path.split(/[\\/]/).pop()} />
        <div className="shell">
          <OutsideFileView path={mode.path} />
        </div>
        <Notices />
      </>
    )
  }
  const popout = mode.kind === 'popout' ? (mode.view as View) : undefined
  let screen: ReactNode = null
  if (config === undefined || !account) screen = null
  else if (withKey || (!account.available && (!config || config.needsSignIn))) screen = <Setup initial={config} account={account.account} onCancel={account.available ? () => setWithKey(false) : undefined} />
  else if (!account.account && (!config || config.needsSignIn)) screen = <SignIn onKey={() => setWithKey(true)} />
  else if (!config) screen = <ChooseFolder account={account.account!} />
  else screen = <Workspace config={config} popout={popout} account={account.account} />
  return (
    <>
      <TitleBar subtitle={config && screen && !withKey ? config.vaultId : undefined} />
      <div className="shell app-container">{screen}</div>
      <Notices />
    </>
  )
}

/** The first screen: sign in with Google (the session is kept), or connect with an access key. */
function SignIn({ onKey }: { onKey: () => void }) {
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  async function signIn() {
    setWaiting(true)
    setError('')
    const problem = await window.bedrock.signIn()
    setWaiting(false)
    if (problem) setError(problem) // on success the main process reloads the window
  }
  return (
    <div className="setup">
      <h1><span className="titlebar-mark setup-mark" aria-hidden="true" /> Bedrock</h1>
      <p className="muted">{tx('Войдите, чтобы работать с командой над общими заметками.')}</p>
      <button type="submit" onClick={signIn} disabled={waiting}>{waiting ? tx('Продолжите в браузере…') : tx('Войти через Google')}</button>
      {error && <p className="error">{tx(error)}</p>}
      <button type="button" className="secondary" onClick={onKey}>{tx('Свой сервер и ключ доступа')}</button>
    </div>
  )
}

/** Right after signing in: where the vault lives on this computer. On Android and Web storage is automatic. */
function ChooseFolder({ account }: { account: { email: string; name: string } }) {
  const autoStorage = isNonDesktop()
  const web = isWeb()
  const folderLabel = web ? 'Память браузера (IndexedDB)' : 'Память приложения'
  const [error, setError] = useState('')
  const [server, setServer] = useState(DEFAULT_SERVER)
  const [opening, setOpening] = useState(autoStorage && !!DEFAULT_SERVER)
  const openAuto = async (url: string) => {
    setOpening(true)
    setError('')
    const problem = await window.bedrock.setConfig({ vaultPath: folderLabel, serverUrl: url, vaultId: 'main', userName: account.name || account.email })
    if (problem) {
      setOpening(false)
      setError(problem)
    } else void window.bedrock.reload()
  }
  useEffect(() => {
    if (autoStorage && DEFAULT_SERVER) void openAuto(DEFAULT_SERVER)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function choose() {
    if (autoStorage) return void openAuto(server)
    const vaultPath = await window.bedrock.pickFolder()
    if (!vaultPath) return
    const problem = await window.bedrock.setConfig({ vaultPath, serverUrl: server, vaultId: 'main', userName: account.name || account.email })
    if (problem) setError(problem)
    else void window.bedrock.reload()
  }
  return (
    <div className="setup">
      <h1><span className="titlebar-mark setup-mark" aria-hidden="true" /> {autoStorage ? tx('Хранилище') : tx('Папка хранилища')}</h1>
      <p className="muted">
        {tx('Вы вошли как ')}{account.email}.{' '}
        {autoStorage
          ? (opening
              ? tx('Подключение…')
              : web
                ? tx('Укажите адрес сервера синхронизации — локальный снимок хранилища сохранится в IndexedDB браузера.')
                : tx('Укажите адрес сервера синхронизации — папка хранилища создастся автоматически в памяти приложения.'))
          : tx('Выберите папку на этом компьютере: в ней будут заметки, общие с командой. Подойдёт пустая или ваша папка Obsidian.')}
      </p>
      {!DEFAULT_SERVER && (
        <label>
          {tx('Адрес сервера')}
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://…" />
        </label>
      )}
      {(!autoStorage || !opening) && (
        <button type="submit" onClick={choose}>{autoStorage ? tx('Открыть хранилище') : tx('Выбрать папку…')}</button>
      )}
      {error && <p className="error">{tx(error)}</p>}
      <p className="muted">{tx('Сервер и хранилище меняются в Настройках → Сервер.')}</p>
      <button type="button" className="secondary" onClick={() => void window.bedrock.signOut()}>{tx('Выйти из аккаунта')}</button>
    </div>
  )
}

/** Replaces the Windows frame: drag area, app name, minimize / maximize / close. macOS keeps its own buttons. */
function TitleBar({ subtitle }: { subtitle?: string }) {
  const platform = window.bedrock.platform
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (platform === 'android' || platform === 'web') return
    void window.bedrock.isMaximized().then(setMaximized)
    return window.bedrock.onMaximized(setMaximized)
  }, [platform])
  if (platform === 'android' || platform === 'web') return null
  // macOS and Windows draw their own window buttons (Windows: with Snap Layouts); leave room for them.
  const room = platform === 'darwin' ? { paddingLeft: 80 } : platform === 'win32' ? { paddingRight: 140 } : undefined
  return (
    <header className="titlebar" style={room}>
      <span className="titlebar-brand">
        <span className="titlebar-mark" aria-hidden="true" />
        Bedrock
      </span>
      {subtitle && <span className="titlebar-title">· {subtitle}</span>}
      {platform === 'linux' && (
        <div className="window-controls">
          <button title={tx("Свернуть")} aria-label={tx("Свернуть")} onClick={() => window.bedrock.minimize()}>
            <Icon icon={Minus} />
          </button>
          <button title={maximized ? tx('Восстановить') : tx('Развернуть')} aria-label={maximized ? tx('Восстановить') : tx('Развернуть')} onClick={() => window.bedrock.toggleMaximize()}>
            <Icon icon={maximized ? Copy : Square} size={maximized ? 14 : 13} />
          </button>
          <button className="close" title={tx("Закрыть")} aria-label={tx("Закрыть")} onClick={() => window.bedrock.close()}>
            <Icon icon={X} />
          </button>
        </div>
      )}
    </header>
  )
}

function Setup({ initial, account, onCancel }: { initial: Config | null; account?: AccountInfo['account']; onCancel?: () => void }) {
  const nonDesktop = isNonDesktop()
  const web = isWeb()
  const [form, setForm] = useState<Config>(() => ({
    vaultPath: initial?.vaultPath ?? (web ? 'Память браузера (IndexedDB)' : nonDesktop ? 'Память приложения' : ''),
    serverUrl: initial?.serverUrl ?? DEFAULT_SERVER,
    vaultId: initial?.vaultId ?? 'main',
    userName: initial?.userName ?? account?.name ?? account?.email ?? '',
    accessKey: '',
  }))
  const [error, setError] = useState('')
  const field = (key: 'vaultPath' | 'serverUrl' | 'vaultId' | 'userName' | 'accessKey') => ({
    value: form[key] ?? '',
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  })

  async function pickFolder() {
    const path = await window.bedrock.pickFolder()
    if (path) setForm({ ...form, vaultPath: path })
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    const problem = await window.bedrock.setConfig(form)
    if (problem) setError(problem)
    else void window.bedrock.reload()
  }

  return (
    <form className="setup" onSubmit={save}>
      <h1><span className="titlebar-mark setup-mark" aria-hidden="true" /> Bedrock</h1>
      {!nonDesktop && (
        <label>
         {tx("Папка хранилища на этом компьютере")}
          <div className="row">
            <input {...field('vaultPath')} readOnly required placeholder={tx("Не выбрана")} />
            <button type="button" onClick={pickFolder}>{tx("Выбрать…")}</button>
          </div>
        </label>
      )}
      <label>
       {tx("Сервер")}
        <input {...field('serverUrl')} required />
      </label>
      <label>
       {tx("Хранилище на сервере")}
        <input {...field('vaultId')} required />
      </label>
      <label>
       {tx("Ваше имя")}
        <input {...field('userName')} required />
      </label>
      <label>
       {tx("Ключ доступа ")}{initial?.hasAccessKey ? tx('(сохранён; оставьте пустым, чтобы не менять)') : tx('(выдаёт владелец сервера; для локального сервера не нужен)')}
        <input {...field('accessKey')} type="password" autoComplete="off" />
      </label>
      {error && <p className="error">{tx(error)}</p>}
      <button type="submit">{initial ? tx('Сохранить и переподключиться') : tx('Открыть')}</button>
      {onCancel && <button type="button" className="secondary" onClick={onCancel}>{tx("Отмена")}</button>}
    </form>
  )
}

const STATUS = { online: tx('В сети'), connecting: tx('Подключение…'), offline: tx('Нет связи — правки сохраняются локально') }

/** Built-in sidebar tabs (modules add their own). */
const BUILTIN_PANELS: Omit<Panel, 'render'>[] = [
  { id: 'files', title: tx('Файлы'), icon: Folder, defaultSide: 'left' },
  { id: 'search', title: tx('Поиск (Ctrl+Shift+F)'), icon: Search, defaultSide: 'left' },
  { id: 'tags', title: tx('Теги'), icon: Hash, defaultSide: 'left' },
  { id: 'bookmarks', title: tx('Закладки'), icon: Bookmark, defaultSide: 'left' },
  { id: 'trash', title: tx('Корзина: удалённые файлы'), icon: Trash2, defaultSide: 'left' },
  { id: 'backlinks', title: tx('Обратные ссылки'), icon: Link2, defaultSide: 'right' },
  { id: 'outgoing', title: tx('Исходящие ссылки'), icon: ExternalLink, defaultSide: 'right' },
  { id: 'outline', title: tx('Оглавление'), icon: ListTree, defaultSide: 'right' },
  { id: 'all-properties', title: tx('Все свойства хранилища'), icon: Tags, defaultSide: 'right' },
  { id: 'footnotes', title: tx('Сноски'), icon: Superscript, defaultSide: 'right' },
  { id: 'local-graph', title: tx('Локальный граф'), icon: Waypoints, defaultSide: 'right' },
  { id: 'unity-github', title: tx('GDD ↔ GitHub'), icon: GitBranch, defaultSide: 'right' },
]

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

/** A bedrock:// link waiting for the vault switch it asked for (survives the window's reload). */
const PENDING_URI = 'bedrock.pendingUri'

type Workspaces = Record<string, { panes: unknown; sides: Sides; leftOpen: boolean; rightOpen: boolean; leftTab: string; rightTab: string }>

function Workspace({ config, popout, account }: { config: Config; popout?: View; account?: AccountInfo['account'] }) {
  const vault = useMemo(() => new Vault(config), [config])
  const onStarted = useRef<() => void>(() => {})
  const [, bumpTitles] = useReducer((n: number) => n + 1, 0) // a web page's title arrived: tab titles follow
  const [started, setStarted] = useState(false)
  useEffect(() => {
    setStarted(false)
    void vault.start().then(() => {
      if (account?.picture) vault.setUserPicture(account.picture)
      setStarted(true)
      onStarted.current()
    })
    return () => vault.stop()
  }, [vault, account?.picture])
  useObsidianTheme(started)
  useSyncExternalStore(vault.subscribe, () => vault.version)
  const deletedOnServer = vault.deletedOnServer
  useEffect(() => {
    if (!deletedOnServer || popout) return
    void (async () => {
      const remove = await confirmDialog({
        title: tx('Хранилище удалено на сервере'),
        message: tx('«{0}» удалили с сервера, поэтому эта копия больше не синхронизируется. Убрать хранилище с этого устройства? На компьютере папка с файлами останется на диске.', config.vaultId),
        confirmLabel: tx('Убрать с устройства'),
        cancelLabel: tx('Оставить без синхронизации'),
        danger: true,
      })
      // only this window's vault: the list may have moved on (the device that deleted it removes it itself)
      const active = remove && (await window.bedrock.listVaults()).find((v) => v.active && v.vaultId === config.vaultId && v.serverUrl === config.serverUrl)
      if (active) await window.bedrock.removeVault(active.id)
    })()
  }, [deletedOnServer]) // eslint-disable-line react-hooks/exhaustive-deps
  useSnippets(vault)
  usePlugins() // re-render when team plugins add commands, panels, status items
  const on = useCorePlugins(vault)
  const showAllFiles = !!vault.settings().showAllFiles
  useEffect(() => void window.bedrock.setAllFileTypes(showAllFiles), [showAllFiles])

  // A pop-out window: one pane with the given view, nothing saved (the main window owns the layout).
  const panes = usePanes(config.vaultId, (v) => v.kind === 'graph' || v.kind === 'web' || !!vault.entry(v.id), !popout)
  useEffect(() => {
    if (popout) panes.navigate(popout)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const activePane = panes.active
  const activeRef = useRef(activePane)
  activeRef.current = activePane
  const tabs = panes.tabsOf(activePane)
  const view = tabs.view
  const setView = panes.navigate
  const editorSettings = useEditorSettings()
  const [editMode, setEditMode] = useState<'live' | 'source'>(() => getEditorSettings().defaultMode)
  // Reading view and a base's YAML are per pane (two panes can show the same note in both modes).
  const [readingIn, setReadingIn] = useState<Record<string, boolean>>({})
  const [baseSourceIn, setBaseSourceIn] = useState<Record<string, boolean>>({})
  const reading = !!readingIn[activePane]
  const setReadingOf = useCallback((pane: string, value: boolean | ((r: boolean) => boolean)) => {
    setReadingIn((m) => ({ ...m, [pane]: typeof value === 'function' ? value(!!m[pane]) : value }))
  }, [])
  const setReading = (value: boolean | ((r: boolean) => boolean)) => setReadingOf(activeRef.current, value)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<boolean | 'server'>(false)
  const onConnectionSettings = () => setSettingsOpen('server')
  const [palette, setPalette] = useState<'commands' | 'switcher' | 'templates' | 'workspace-load' | 'workspace-delete' | null>(null)
  const [vaultSettingsOpen, setVaultSettingsOpen] = useState(false)
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  const [modal, setModal] = useState<{ render: (close: () => void) => ReactNode } | null>(null)
  const mobile = useIsMobile()
  const android = isAndroid()
  const kbOpen = useKeyboardOpen()
  const mobileRef = useRef(mobile)
  mobileRef.current = mobile
  const [tabSwitcherOpen, setTabSwitcherOpen] = useState(false)
  const [editorFocused, setEditorFocused] = useState(false)
  const [pendingShare, setPendingShare] = useState<SharedContent | null>(null)
  const [leftOpen, setLeftOpen] = useState(() => !popout && !mobile && localStorage.getItem('bedrock.left') !== '0')
  const [rightOpen, setRightOpen] = useState(() => !popout && !mobile && localStorage.getItem('bedrock.right') === '1')
  const [ribbonOpen, setRibbonOpen] = useState(() => !popout && localStorage.getItem('bedrock.ribbon') !== '0')
  const toggleLeft = useCallback(() => {
    setLeftOpen((v) => {
      const next = !v
      if (next && mobileRef.current) setRightOpen(false)
      return next
    })
  }, [])
  const toggleRight = useCallback(() => {
    setRightOpen((v) => {
      const next = !v
      if (next && mobileRef.current) setLeftOpen(false)
      return next
    })
  }, [])
  const closeDrawers = useCallback(() => {
    if (!mobileRef.current) return
    setLeftOpen(false)
    setRightOpen(false)
  }, [])
  useEffect(() => {
    if (mobile) {
      setLeftOpen(false)
      setRightOpen(false)
    }
  }, [mobile])
  const [sideWidths, setSideWidths] = useState<{ left: number; right: number }>(() => {
    const saved = readJson('bedrock.sideWidths') as { left?: number; right?: number } | null
    return { left: Math.max(180, Math.min(520, saved?.left ?? 280)), right: Math.max(180, Math.min(520, saved?.right ?? 280)) }
  })
  const [leftTab, setLeftTab] = useState(() => localStorage.getItem('bedrock.leftTab') ?? 'files')
  const [rightTab, setRightTab] = useState(() => localStorage.getItem('bedrock.rightTab') ?? 'backlinks')
  const [savedSides, setSavedSides] = useState(() => readJson('bedrock.sides'))
  const [query, setQuery] = useState('')
  const editorViews = useRef(new Map<string, EditorView>())
  const activeEditor = () => editorViews.current.get(activeRef.current) ?? null
  const pendingJump = useRef<{ pane: string; line: number } | null>(null)

  useEffect(() => {
    if (popout) return
    localStorage.setItem('bedrock.editMode', editMode)
    if (!mobile) {
      localStorage.setItem('bedrock.left', leftOpen ? '1' : '0')
      localStorage.setItem('bedrock.right', rightOpen ? '1' : '0')
      localStorage.setItem('bedrock.ribbon', ribbonOpen ? '1' : '0')
      localStorage.setItem('bedrock.sideWidths', JSON.stringify(sideWidths))
    }
    localStorage.setItem('bedrock.leftTab', leftTab)
    localStorage.setItem('bedrock.rightTab', rightTab)
    localStorage.setItem('bedrock.sides', JSON.stringify(savedSides))
  }, [editMode, leftOpen, rightOpen, ribbonOpen, sideWidths, leftTab, rightTab, savedSides, mobile, popout])

  const startSideResize = (side: 'left' | 'right', e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sideWidths[side]
    const move = (ev: MouseEvent) => {
      const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX
      const next = Math.max(180, Math.min(520, startW + delta))
      setSideWidths((w) => ({ ...w, [side]: next }))
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const files = vault.list()
  const peers = vault.peers()
  /** What a tab shows: a note, canvas, base or attachment (each undefined unless it is that kind). */
  const resolveView = (v: View | null) => {
    const noteId = v?.kind === 'note' ? v.id : null
    const entry = noteId ? vault.entry(noteId) : undefined
    const kind = entry && !entry.hash ? docKind(entry.path) : null
    return {
      noteId,
      doc: noteId ? vault.doc(noteId) : undefined,
      current: kind === 'note' && entry ? { id: noteId!, path: entry.path } : undefined,
      attachment: entry?.hash ? entry : undefined,
      canvas: kind === 'canvas' ? entry : undefined,
      base: kind === 'base' ? entry : undefined,
    }
  }
  const { noteId, current, canvas: activeCanvas, base: activeBase } = resolveView(view)
  const activeEntry = noteId ? vault.entry(noteId) : undefined
  const historyButton = (id: string) => (
    <button title={tx("История версий: кто и что менял")} aria-label={tx("История версий")} className="icon-btn" onClick={() => setHistoryFor(id)}><Icon icon={History} /></button>
  )
  const notesKey = files.map((f) => f.path).join('\n')

  // How the last click asked to open a link: Ctrl (or the middle button) = new tab, Ctrl+Alt = new pane.
  // In source mode Ctrl+click is how links are followed at all, so there it means "this tab".
  const intent = useRef({ at: 0, newTab: false, split: false })
  useEffect(() => {
    const record = (e: MouseEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const source = !!(e.target as HTMLElement | null)?.closest?.('.editor.source')
      intent.current = { at: Date.now(), split: mod && e.altKey, newTab: e.button === 1 || (mod && !e.altKey && !source) }
    }
    addEventListener('mousedown', record, true)
    return () => removeEventListener('mousedown', record, true)
  }, [])
  const takeIntent = () => {
    const i = intent.current
    intent.current = { at: 0, newTab: false, split: false }
    return Date.now() - i.at < 1500 ? i : null
  }

  const openInSplit = useCallback((v: View, dir: 'row' | 'column' = 'row') => void panes.split(activeRef.current, dir, v), [panes.split])
  const openInWindow = useCallback((v: View) => {
    void vault.saveAll().then(() => window.bedrock.openWindow(v))
  }, [vault])

  /** Opens a file, optionally at a line (search results, backlinks, outline) or PDF subpath (`page=N`). Without `inNewTab`, settings & click modifiers decide. */
  const openNote = useCallback((id: string, line?: number, inNewTab?: boolean, sub?: string) => {
    const how = takeIntent()
    if (inNewTab === undefined && how?.split) return openInSplit({ kind: 'note', id, ...(sub ? { sub } : {}) })
    const es = getEditorSettings()
    const forceNewTab = inNewTab === true || (inNewTab === undefined && !!how?.newTab)
    const targetView: View = { kind: 'note', id, ...(sub ? { sub } : {}) }
    const reuseExisting = es.reuseExistingTab && !forceNewTab
    const existing = reuseExisting ? panes.findTab(targetView, activeRef.current) : null
    const newTab = inNewTab ?? (how?.newTab ? true : es.openInNewTab)
    const reuseEmpty = inNewTab === undefined && !how?.newTab && es.openInNewTab
    const targetPane = existing?.pane ?? activeRef.current
    if (line !== undefined) {
      setReadingOf(targetPane, false)
      pendingJump.current = { pane: targetPane, line }
      const editor = editorViews.current.get(targetPane)
      if (editor && (existing || (noteIdRef.current === id && !newTab))) {
        jump(editor, line)
        pendingJump.current = null
      }
    }
    if (!existing && newTab && line === undefined) setReadingOf(targetPane, es.defaultView === 'reading')
    rememberRecent('bedrock.recent.files', id) // the quick switcher lists recent files first
    setView(targetView, newTab, undefined, { reuseExisting, reuseEmpty })
    closeDrawers()
  }, [setView, setReadingOf, openInSplit, closeDrawers, panes.findTab])
  const noteIdRef = useRef(noteId)
  noteIdRef.current = noteId
  const activePathRef = useRef<string | undefined>(undefined)
  activePathRef.current = noteId ? vault.entry(noteId)?.path : undefined

  const open = useCallback((raw: string) => {
    if (/^unity:/i.test(raw.trim())) return void openUnityPreview(raw.trim().slice(6).trim())
    const { target, sub } = splitTarget(raw)
    const id = target ? vault.resolve(target, true, activePathRef.current) : noteIdRef.current
    if (!id) return
    const entry = vault.entry(id)
    if (entry?.hash && mediaKind(entry.path) === 'pdf' && sub) {
      const es = getEditorSettings()
      rememberRecent('bedrock.recent.files', id)
      setView({ kind: 'note', id, sub }, es.openInNewTab, undefined, { reuseExisting: es.reuseExistingTab, reuseEmpty: es.openInNewTab })
      return
    }
    const line = sub ? findSubpathLine(vault.text(id), sub) : null
    openNote(id, line ?? undefined)
  }, [vault, openNote, setView])
  const embed = useCallback((target: string) => vault.embedSource(target, noteIdRef.current ?? undefined), [vault])
  const [, setRenderTick] = useState(0)
  useEffect(() => onRenderChange(() => setRenderTick((t) => t + 1)), [])
  useMemo(() => bindPropertyTypes(vault.meta), [vault]) // the vault's shared property types
  useMemo(() => registerCodeBlock('query', (el, source) => renderQueryBlock(el, source, { vault, openNote })), [vault, openNote])
  useMemo(() => setCalcResolver((target) => {
    const id = vault.resolve(target)
    return id ? vault.text(id) : null
  }), [vault]) // calc use: [[Note#Block]]
  useMemo(() => bindGithubVault(vault), [vault])
  /** A date property's day: open (or create) that daily note. */
  const openDate = useCallback(async (d: string) => {
    const date = localDate(d)
    const id = date ? await vault.dailyNote(date) : undefined
    if (id) openNote(id)
  }, [vault, openNote])
  // Set while rendering, not in an effect: notes (children) render their embeds before a parent's effects run.
  useMemo(() => {
    setWidgetMounter((el, spec) => mountEmbed(el, spec, { vault, open, openFile: openNote }))
    setLinkOpener(open)
    setPropertyHooks({
      openLink: open,
      suggestions: () => {
        const keys = new Set<string>()
        const tags = new Set<string>()
        const values: Record<string, Set<string>> = {}
        for (const n of vault.notesWithText()) {
          for (const t of n.tags) tags.add(t)
          for (const [k, v] of Object.entries(n.props)) {
            keys.add(k)
            const arr = Array.isArray(v) ? v : v != null && v !== '' ? [v] : []
            const set = (values[k] ??= new Set())
            for (const item of arr) if (typeof item === 'string' || typeof item === 'number') set.add(String(item))
          }
        }
        return {
          keys: [...keys].sort(),
          tags: [...tags].sort(),
          values: Object.fromEntries(Object.entries(values).map(([k, s]) => [k, [...s].sort()])),
        }
      },
    })
  }, [vault, open, openNote])
  const host = useMemo<LinkHost>(
    () => ({
      exists: (t) => !t || !!vault.resolve(t, false, activePathRef.current),
      open,
      names: () => vault.linkNames(),
      embed,
      saveAttachment: (name, bytes) => vault.saveAttachment(name, bytes, activePathRef.current),
      ...vaultLinkHost(vault, () => activePathRef.current),
      openDate,
    }),
    [vault, open, embed, openDate],
  )

  useEffect(
    () =>
      window.bedrock.onEditorAction?.((action) => {
        const view = activeEditor()
        if (!view || view.state.readOnly) return
        if (action === 'link') addInternalLink(view)
        else if (action === 'callout') insertCallout(view)
        else if (action === 'table') insertTable(view)
        else applyEditorFormat(view, action as EditorFormat)
      }),
    [],
  )

  /** Text at the cursor (or at the end in reading view). */
  const insertText = (text: string) => {
    const view = activeEditor()
    if (view) view.dispatch(view.state.replaceSelection(text))
    else if (current) vault.replaceText(current.id, vault.text(current.id) + text)
  }

  /** Obsidian's "Insert template": body at the cursor, properties merged into the note's. */
  const insertTemplate = (templateId: string) => {
    if (!current) return
    const filled = fillTemplate(vault.text(templateId), displayName(current.path), vault.settings())
    const view = activeEditor()
    const text = view ? view.state.doc.toString() : vault.text(current.id)
    const { noteText, body } = applyTemplateProperties(text, filled)
    const oldEnd = readFrontmatter(text)?.end ?? 0
    let at = view ? view.state.selection.main.head : text.length
    at = Math.max(at, oldEnd) + (noteText.length - text.length) // after the (now longer) properties
    vault.replaceText(current.id, noteText.slice(0, at) + body + noteText.slice(at))
  }

  const openDaily = async () => {
    const id = await vault.dailyNote()
    if (id) openNote(id, undefined, false)
    else notify(tx('Не получилось создать ежедневную заметку: проверьте папку и формат в настройках хранилища'))
  }
  /** The existing daily note before / after the open one (by the day in its name). */
  const stepDaily = (dir: -1 | 1) => {
    const s = vault.settings()
    const format = s.dailyFormat || 'YYYY-MM-DD'
    const folder = s.dailyFolder.replace(/^\/+|\/+$/g, '')
    const days = vault.list().flatMap((n) => {
      const slash = n.path.lastIndexOf('/')
      if (n.path.slice(0, Math.max(0, slash)) !== folder) return []
      const day = parseDateName(n.path.slice(slash + 1).replace(/\.md$/, ''), format)
      return day ? [{ id: n.id, t: day.getTime() }] : []
    }).sort((a, b) => a.t - b.t)
    const here = current && days.find((d) => d.id === current.id)
    if (!here) return void notify(tx('Откройте ежедневную заметку'))
    const next = dir < 0 ? days.filter((d) => d.t < here.t).pop() : days.find((d) => d.t > here.t)
    if (next) openNote(next.id, undefined, false)
    else notify(dir < 0 ? tx('Более ранних ежедневных заметок нет') : tx('Более поздних ежедневных заметок нет'))
  }
  // Android Quick Capture widget + WorkManager background sync: keep daily folder/format synced and drain any queued captures on start/resume.
  useEffect(() => {
    if (!isAndroid() || popout) return
    const syncMeta = () => {
      const s = vault.settings()
      void window.bedrock.configureBackgroundSync({ dailyFolder: s.dailyFolder, dailyFormat: s.dailyFormat }).catch(() => {})
    }
    const drain = async () => {
      if (vault.client.readOnly) return
      const items = await window.bedrock.takeQuickCaptures().catch(() => [])
      if (!items.length) return
      const status = await window.bedrock.getBackgroundSyncStatus().catch(() => null)
      const inboxPath = sanitizeInboxPath(status?.inboxPath || 'Inbox.md')
      let saved = 0
      for (const item of items) {
        const entry = formatQuickCaptureEntry(item.text, item.createdAt)
        if (!entry) continue
        if (item.target === 'daily') {
          const id = await vault.dailyNote(new Date(item.createdAt))
          if (id) {
            const cur = vault.text(id)
            vault.replaceText(id, cur ? `${cur.replace(/\s+$/, '')}\n${entry}\n` : `${entry}\n`)
            saved++
            continue
          }
        }
        const existing = vault.idByPath(inboxPath)
        if (existing) {
          const cur = vault.text(existing)
          vault.replaceText(existing, cur ? `${cur.replace(/\s+$/, '')}\n${entry}\n` : `${entry}\n`)
          saved++
        } else {
          const created = vault.createAt(inboxPath, `${entry}\n`)
          if ('id' in created) saved++
        }
      }
      if (saved) notify(tx('Сохранено быстрых заметок: {0}', saved), 'info')
    }
    syncMeta()
    void drain()
    const offResume = window.bedrock.onResume(() => {
      syncMeta()
      void drain()
    })
    return () => {
      offResume()
    }
  }, [vault, popout])

  // what the vault settings ask to open when it opens (main window only)
  onStarted.current = () => {
    if (popout) return
    const s = vault.settings()
    const startId = s.startupFile ? vault.resolve(s.startupFile) : undefined
    if (startId) openNote(startId, undefined, false)
    if (s.dailyOnStartup && on('daily')) void openDaily()
    // a bedrock:// link for this vault switched the window here: finish it
    const pending = sessionStorage.getItem(PENDING_URI)
    sessionStorage.removeItem(PENDING_URI)
    if (pending) void outside.current.uri(pending)
  }
  // One stable callback per pane (a new one would make the editor rebuild itself).
  const onViewFns = useRef(new Map<string, (v: EditorView | null) => void>())
  const onViewOf = (pane: string) => {
    let f = onViewFns.current.get(pane)
    if (!f) {
      f = (v) => {
        if (!v) return void editorViews.current.delete(pane)
        editorViews.current.set(pane, v)
        if (pendingJump.current?.pane === pane) jump(v, pendingJump.current.line)
        pendingJump.current = null
      }
      onViewFns.current.set(pane, f)
    }
    return f
  }

  // --- sidebars ---
  const showModal = useCallback((render: (close: () => void) => ReactNode) => setModal({ render }), [])
  useEffect(() => {
    setUnityPreviewOpener((q) => showModal((close) => <UnityFileModal query={q} onClose={close} />))
    setBalancePrOpener((draft) => showModal((close) => <GithubPrDialog draft={draft} onClose={close} />))
    return () => {
      setUnityPreviewOpener(null)
      setBalancePrOpener(null)
    }
  }, [showModal])

  /** `folder` undefined: where the "default location for new notes" setting says. */
  const createNote = useCallback((folder?: string, kind: DocKind = 'note') => {
    const id = vault.newNote(folder, kind, activePathRef.current)
    setView({ kind: 'note', id })
    setReading(false)
    if (mobileRef.current) {
      closeDrawers()
      if (kind === 'note') requestAnimationFrame(focusTitle)
    } else {
      setRenaming(id)
      setLeftOpen(true)
      setLeftTab('files')
    }
  }, [vault, closeDrawers]) // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (id: string, path: string) => {
    if (
      !(await confirmDialog({
        title: tx('Удалить файл?'),
        message: tx("Удалить «{0}» у всех? Его можно будет восстановить из корзины (значок корзины слева) в течение 30 дней.", path),
        confirmLabel: tx('Удалить'),
        danger: true,
      }))
    ) return
    const orphans = vault.orphanAttachments([id])
    vault.remove(id)
    if (noteId === id) setView(null)
    await removeOrphans(vault, orphans)
  }

  const noFile = <div className="panel muted">{tx("Откройте заметку")}</div>
  const following = useFollowing()
  useSyncExternalStore(subscribeUnread, unread) // the «Упоминания (N)» tab title
  const ctxRefCollab = useRef<AppCtx | null>(null)
  // Panels are built before ctx (ctx needs their layout); this reads the latest ctx when a panel actually uses it.
  const lazyCtx = useMemo(() => new Proxy({} as AppCtx, { get: (_, key) => ctxRefCollab.current![key as keyof AppCtx] }), [])
  const panelList: Panel[] = [
    {
      ...BUILTIN_PANELS[0],
      render: () => <FileTree vault={vault} activeId={noteId} peers={peers} onOpen={openNote} onNewNote={createNote} renaming={renaming} setRenaming={setRenaming} onDelete={remove} ctx={ctx} onHistory={setHistoryFor} />,
    },
    { ...BUILTIN_PANELS[1], render: () => <SearchView vault={vault} query={query} setQuery={setQuery} onOpen={openNote} /> },
    { ...BUILTIN_PANELS[2], render: () => <TagsView vault={vault} onTag={(t) => (setQuery(`tag:#${t}`), showPanel('search'))} /> },
    { ...BUILTIN_PANELS[3], render: () => <BookmarksPanel vault={vault} onOpenNote={openNote} onSearch={(q) => (setQuery(q), showPanel('search'))} ctx={ctx} /> },
    { ...BUILTIN_PANELS[4], render: () => <TrashPanel vault={vault} onOpen={openNote} /> },
    { ...BUILTIN_PANELS[5], render: () => (current ? <Backlinks vault={vault} id={current.id} onOpen={openNote} /> : noFile) },
    { ...BUILTIN_PANELS[6], render: () => (current ? <OutgoingLinks vault={vault} id={current.id} onOpenTarget={open} /> : noFile) },
    {
      ...BUILTIN_PANELS[7],
      render: () =>
        current ? (
          <OutlineView
            vault={vault}
            id={current.id}
            onJump={(line, index) => {
              closeDrawers()
              if (reading) document.querySelectorAll('.main.active-pane .markdown-body :is(h1,h2,h3,h4,h5,h6), .markdown-body :is(h1,h2,h3,h4,h5,h6)')[index]?.scrollIntoView({ block: 'start' })
              else if (activeEditor()) jump(activeEditor()!, line)
            }}
          />
        ) : (
          noFile
        ),
    },
    {
      ...BUILTIN_PANELS[9],
      render: () => (current ? <FootnotesView text={vault.text(current.id)} onJump={(line) => activeEditor() ? jump(activeEditor()!, line) : openNote(current.id, line)} /> : noFile),
    },
    { ...BUILTIN_PANELS[8], render: () => <PropertiesView vault={vault} onSearch={(q) => (setQuery(q), showPanel('search'))} activeId={current || activeCanvas ? noteId : null} openDate={openDate} /> },
    {
      ...BUILTIN_PANELS[10],
      render: () =>
        current ? (
          <div className="sidebar-graph">
            <Graph
              vault={vault}
              localId={current.id}
              compact
              onOpen={(node) => {
                if (node.kind === 'tag') return (setQuery(`tag:${node.name}`), showPanel('search'))
                if (node.kind === 'unresolved') return open(node.path!)
                openNote(node.id)
              }}
            />
          </div>
        ) : (
          noFile
        ),
    },
    {
      ...BUILTIN_PANELS[11],
      render: () => <UnityAuditPanel vault={vault} onOpenNote={openNote} onOpenVaultSettings={() => setVaultSettingsOpen(true)} />,
    },
    ...pluginSidePanels(),
    ...collabPanels(lazyCtx).map((p) => ({ ...p, defaultSide: p.side })),
  ]
  const PANEL_PLUGIN: Record<string, CorePluginId> = { tags: 'tags', bookmarks: 'bookmarks', trash: 'history', backlinks: 'backlinks', outgoing: 'outgoing', outline: 'outline', 'local-graph': 'graph' }
  const shownPanels = panelList.filter((p) => !PANEL_PLUGIN[p.id] || on(PANEL_PLUGIN[p.id]))
  const panelMap = new Map(shownPanels.map((p) => [p.id, p]))
  const sides = normalizeSides(savedSides, shownPanels)
  const leftActive = sides.left.includes(leftTab) ? leftTab : sides.left[0]
  const rightActive = sides.right.includes(rightTab) ? rightTab : sides.right[0]
  const movePanelTo = (id: string, side: 'left' | 'right', before?: string) => {
    setSavedSides(movePanel(sides, id, side, before))
    if (side === 'left') (setLeftTab(id), setLeftOpen(true))
    else (setRightTab(id), setRightOpen(true))
  }
  /** Shows a sidebar tab on whichever side it is. */
  const showPanel = (id: string) => {
    if (sides.right.includes(id)) {
      setRightOpen(true)
      if (mobileRef.current) setLeftOpen(false)
      setRightTab(id)
    } else {
      setLeftOpen(true)
      if (mobileRef.current) setRightOpen(false)
      setLeftTab(id)
    }
  }

  // --- workspaces (named layouts, personal) ---
  const wsKey = `bedrock.workspaces.${config.vaultId}`
  const workspaces = () => (readJson(wsKey) as Workspaces | null) ?? {}
  const saveWorkspace = (name: string) => {
    const all = workspaces()
    all[name] = { panes: panes.snapshot(), sides, leftOpen, rightOpen, leftTab: leftActive, rightTab: rightActive }
    localStorage.setItem(wsKey, JSON.stringify(all))
  }
  const loadWorkspace = (name: string) => {
    const w = workspaces()[name]
    if (!w) return
    panes.load(w.panes)
    setSavedSides(w.sides)
    setLeftOpen(w.leftOpen)
    setRightOpen(w.rightOpen)
    setLeftTab(w.leftTab)
    setRightTab(w.rightTab)
  }
  const deleteWorkspace = (name: string) => {
    const all = workspaces()
    delete all[name]
    localStorage.setItem(wsKey, JSON.stringify(all))
  }

  const ctx: AppCtx = {
    vault,
    openNote,
    open,
    setView,
    openInWindow,
    openInSplit,
    activeFile: noteId && activeEntry ? { id: noteId, path: activeEntry.path } : undefined,
    activeEditor,
    createFile: createNote,
    showLeft: showPanel,
    showRight: showPanel,
    search: (q) => {
      setQuery(q)
      showPanel('search')
    },
    showModal,
    userName: config.userName,
  }
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx
  ctxRefCollab.current = ctx
  // records us in the vault's people list (for @ suggestions) and watches for new mentions of us
  useEffect(() => (popout ? undefined : startCollab(vault, config.userName)), [vault, config.userName, popout])
  useEffect(() => (popout ? undefined : startPlugins(vault, config.vaultId, () => ctxRef.current)), [vault, config.vaultId, popout]) // unloads on vault close
  // .obsidian/ (Obsidian's settings on this computer) and Obsidian community plugins: main window, once the vault is read
  useEffect(() => (popout || !started ? undefined : startObsidianBridge(vault, config.vaultId)), [vault, config.vaultId, popout, started])
  useEffect(
    () =>
      popout || !started
        ? undefined
        : startCommunityPlugins(vault, config.vaultId, () => ctxRef.current, (id) => {
            const c = commandsRef.current.find((x) => x.id === bedrockCommand(id) || x.id === id)
            c?.run()
            return !!c
          }),
    [vault, config.vaultId, popout, started],
  )

  const commands: Command[] = [
    { id: 'new', label: tx('Создать заметку'), hotkey: 'Ctrl+N', run: () => createNote() },
    { id: 'new-canvas', label: tx('Создать холст (Canvas)'), run: () => createNote(undefined, 'canvas') },
    { id: 'new-base', label: tx('Создать базу (Bases)'), run: () => createNote(undefined, 'base') },
    { id: 'switcher', label: tx('Быстрый переход к заметке'), hotkey: 'Ctrl+O', run: () => setPalette('switcher') },
    { id: 'search', label: tx('Поиск по хранилищу'), hotkey: 'Ctrl+Shift+F', run: () => showPanel('search') },
    { id: 'files', label: tx('Показать файлы'), run: () => showPanel('files') },
    { id: 'tags', label: tx('Показать теги'), run: () => showPanel('tags') },
    { id: 'graph', label: tx('Открыть граф'), hotkey: 'Ctrl+G', run: () => setView({ kind: 'graph' }) },
    { id: 'backlinks', label: tx('Показать обратные ссылки'), run: () => showPanel('backlinks') },
    { id: 'outgoing', label: tx('Показать исходящие ссылки'), run: () => showPanel('outgoing') },
    { id: 'outline', label: tx('Показать оглавление'), run: () => showPanel('outline') },
    { id: 'left', label: tx('Левая панель: показать/скрыть'), run: () => setLeftOpen((v) => !v) },
    { id: 'right', label: tx('Правая панель: показать/скрыть'), run: () => setRightOpen((v) => !v) },
    { id: 'ribbon', label: tx('Лента кнопок (Ribbon): показать/скрыть'), run: () => setRibbonOpen((v) => !v) },
    { id: 'split-right', label: tx('Разделить вправо'), run: () => void panes.split(activePane, 'row') },
    { id: 'split-down', label: tx('Разделить вниз'), run: () => void panes.split(activePane, 'column') },
    ...(panes.count > 1 ? [{ id: 'close-pane', label: tx('Закрыть панель'), run: () => panes.closePane(activePane) }] : []),
    { id: 'reopen-tab', label: tx('Открыть закрытую вкладку'), hotkey: 'Ctrl+Shift+T', run: panes.reopenClosed },
    { id: 'pin-tab', label: tabs.tabs[tabs.active]?.pinned ? tx('Открепить вкладку') : tx('Закрепить вкладку'), run: () => tabs.togglePin(tabs.active) },
    { id: 'stacked', label: tabs.stacked ? tx('Обычные вкладки') : tx('Вкладки стопкой'), run: tabs.toggleStacked },
    { id: 'workspace-save', label: tx('Раскладки: сохранить текущую…'), run: () => showModal((close) => <NameDialog title={tx("Сохранить раскладку")} placeholder={tx("Название, например «Письмо»")} onOk={(name) => (saveWorkspace(name), close())} onClose={close} />) },
    { id: 'workspace-load', label: tx('Раскладки: открыть…'), run: () => setPalette('workspace-load') },
    { id: 'workspace-delete', label: tx('Раскладки: удалить…'), run: () => setPalette('workspace-delete') },
    { id: 'random', label: tx('Открыть случайную заметку'), run: () => {
      const pool = files.filter((f) => !vault.isExcluded(f.path))
      if (pool.length) openNote(pool[Math.floor(Math.random() * pool.length)].id)
    } },
    { id: 'daily', label: tx('Открыть заметку на сегодня'), hotkey: 'Alt+D', run: openDaily },
    { id: 'daily-prev', label: tx('Предыдущая ежедневная заметка'), run: () => stepDaily(-1) },
    { id: 'daily-next', label: tx('Следующая ежедневная заметка'), run: () => stepDaily(1) },
    { id: 'unique', label: tx('Создать уникальную заметку'), run: () => { const id = vault.uniqueNote(); if (id) openNote(id) } },
    { id: 'bookmarks', label: tx('Показать закладки'), run: () => showPanel('bookmarks') },
    { id: 'trash', label: tx('Корзина: удалённые файлы'), run: () => showPanel('trash') },
    { id: 'vault-settings', label: tx('Настройки хранилища: шаблоны, ежедневные заметки'), run: () => setVaultSettingsOpen(true) },
    { id: 'appearance', label: tx('Внешний вид'), run: () => setSettingsOpen(true) },
    { id: 'publish', label: tx('Публикация: сайт из заметок'), run: () => showModal((close) => <PublishDialog vault={vault} siteUrl={`${config.serverUrl.replace(/\/$/, '')}/site/${config.vaultId}/`} onClose={close} />) },
    { id: 'settings-history', label: tx('История настроек хранилища'), run: () => setHistoryFor('meta:settings') },
    ...(current || activeCanvas || activeBase ? [{ id: 'history', label: tx('История версий файла'), run: () => setHistoryFor(noteId) }] : []),
    { id: 'connection', label: tx('Настройки сервера (адрес, аккаунт, ключ доступа)'), run: onConnectionSettings },
    ...(current
      ? [
          { id: 'local', label: tx('Локальный граф текущей заметки'), run: () => setView({ kind: 'local', id: current.id }) },
          { id: 'reading', label: tx('Чтение / редактирование'), hotkey: 'Ctrl+E', run: () => setReading((r) => !r) },
          { id: 'reading-beside', label: tx('Чтение и редактирование рядом'), run: () => setReadingOf(panes.split(activePane, 'row'), !reading) },
          { id: 'source', label: tx('Live Preview / исходный код'), run: () => setEditMode((m) => (m === 'live' ? 'source' : 'live')) },
          { id: 'rename', label: tx('Переименовать заметку'), hotkey: 'F2', run: focusTitle },
          ...(!vault.client.readOnly
            ? [
                {
                  id: 'rename-heading',
                  label: tx('Переименовать заголовок (с обновлением ссылок)'),
                  run: () => {
                    const ed = activeEditor()
                    const cursorLine = ed ? ed.state.doc.lineAt(ed.state.selection.main.head).number - 1 : undefined
                    showModal((close) => <RenameHeadingDialog vault={vault} id={current.id} initialLine={cursorLine} onClose={close} />)
                  },
                },
              ]
            : []),
          { id: 'delete', label: tx('Удалить заметку'), run: () => remove(current.id, current.path) },
          { id: 'template', label: tx('Вставить шаблон'), hotkey: 'Alt+T', run: () => setPalette('templates') },
          { id: 'insert-date', label: tx('Вставить текущую дату'), run: () => insertText(formatDate(new Date(), vault.settings().dateFormat)) },
          { id: 'insert-time', label: tx('Вставить текущее время'), run: () => insertText(formatDate(new Date(), vault.settings().timeFormat)) },
          { id: 'bookmark', label: vault.isBookmarked({ kind: 'note', id: current.id }) ? tx('Убрать из закладок') : tx('Добавить в закладки'), run: () => vault.toggleBookmark({ kind: 'note', id: current.id }) },
          ...(!vault.client.readOnly && githubConfig(vault)
            ? [{ id: 'github-create-issue', label: tx('Создать GitHub Issue из заметки'), run: () => showModal((close) => <GithubIssueDialog vault={vault} noteId={current.id} onClose={close} />) }]
            : []),
        ]
      : []),
  ]
  commands.push(
    { id: 'palette', label: tx('Палитра команд'), hotkey: 'Ctrl+P', run: () => setPalette('commands') },
    { id: 'manage-vaults', label: tx('Хранилища: переключить, добавить, убрать…'), run: () => showModal((close) => <ManageVaults onClose={close} />) },
    { id: 'open-in-window', label: tx('Открыть в отдельном окне'), run: () => view && openInWindow(view) },
    {
      id: 'web-viewer',
      label: tx('Встроенный браузер: открыть адрес…'),
      run: () =>
        showModal((close) => (
          <NameDialog
            title={tx("Открыть во встроенном браузере")}
            placeholder="https://…"
            onOk={(url) => {
              close()
              setView({ kind: 'web', url: /^https?:\/\//.test(url) ? url : `https://${url}` }, true)
            }}
            onClose={close}
          />
        )),
    },
    exportPdfCommand(ctx),
    ...collabCommands(ctx),
    ...pluginCommands(),
    ...updateCommands(),
    { id: 'all-properties', label: tx('Показать все свойства'), run: () => showPanel('all-properties') },
    { id: 'footnotes', label: tx('Показать сноски'), run: () => showPanel('footnotes') },
    { id: 'unity-github-panel', label: tx('Показать сверку GDD ↔ GitHub'), run: () => showPanel('unity-github') },
    ...(githubConfig(vault)
      ? [{ id: 'github-refresh-tree', label: tx('Обновить дерево GitHub'), run: () => void ensureGithubTree(true, githubConfig(vault)).then((s) => notify(s?.error ? s.error : tx('Дерево GitHub обновлено ({0} файлов)', s?.entries.length ?? 0), s?.error ? 'error' : 'info')) }]
      : []),
    ...(current ? [{ id: 'slides', label: tx('Слайды: показать заметку как презентацию'), run: () => showModal((close) => <Slides text={vault.text(current.id)} embed={embed} onClose={close} open={open} />) }] : []),
    ...foldCommands(activeEditor),
    ...explorerCommands(ctx),
    ...markdownCommands(ctx),
    ...searchCommands(ctx),
    ...composerCommands(ctx),
    ...audioCommands(ctx),
  )
  // Commands of switched-off modules (Settings → Модули) disappear.
  const COMMAND_PLUGIN: Record<string, CorePluginId> = {
    graph: 'graph', local: 'graph', 'new-canvas': 'canvas', 'new-base': 'bases', daily: 'daily', 'daily-prev': 'daily', 'daily-next': 'daily', template: 'templates', unique: 'unique',
    random: 'random', switcher: 'switcher', 'workspace-save': 'workspaces', 'workspace-load': 'workspaces', 'workspace-delete': 'workspaces',
    bookmarks: 'bookmarks', bookmark: 'bookmarks', backlinks: 'backlinks', outgoing: 'outgoing', outline: 'outline', tags: 'tags',
    'composer-merge': 'composer', 'composer-extract': 'composer', 'composer-settings': 'composer', 'audio-record': 'recorder', 'audio-pause': 'recorder',
    'web-viewer': 'webviewer', history: 'history', trash: 'history', 'settings-history': 'history', publish: 'publish', slides: 'slides',
  }
  const DESKTOP_ONLY_COMMANDS = new Set(['open-in-window', 'export-pdf', 'check-updates', 'install-update', 'show-in-system', 'open-default-app'])
  const WIDE_ONLY_COMMANDS = new Set(['split-right', 'split-down', 'close-pane', 'reading-beside', 'stacked', 'ribbon'])
  const visible = commands.filter(
    (c) => (!COMMAND_PLUGIN[c.id] || on(COMMAND_PLUGIN[c.id])) && !(isNonDesktop() && DESKTOP_ONLY_COMMANDS.has(c.id)) && !(mobile && WIDE_ONLY_COMMANDS.has(c.id)),
  )
  commands.length = 0
  commands.push(...visible)
  const commandsRef = useRef(commands)
  commandsRef.current = commands
  const allCommands = useCallback(() => commandsRef.current, [])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return // the editor handled it (e.g. Ctrl+G = find next there)
      const mod = e.ctrlKey || e.metaKey
      // tabs: fixed keys, as in Obsidian
      if (mod && !e.altKey && !e.shiftKey && (e.code === 'KeyT' || e.code === 'KeyW' || /^Digit[1-9]$/.test(e.code))) {
        e.preventDefault()
        const t = tabsRef.current
        if (e.code === 'KeyT') t.newTab()
        else if (e.code === 'KeyW') t.close(t.active)
        else t.select(e.code === 'Digit9' ? t.tabs.length - 1 : Number(e.code.slice(5)) - 1)
        return
      }
      if (mod && !e.altKey && e.code === 'Tab') {
        e.preventDefault()
        const t = tabsRef.current
        return t.select((t.active + (e.shiftKey ? -1 : 1) + t.tabs.length) % t.tabs.length)
      }
      if (e.altKey && !mod && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault()
        return e.code === 'ArrowLeft' ? tabsRef.current.back() : tabsRef.current.forward()
      }
      if (e.key === 'Escape') return
      const cmd = matchCommand(e, commandsRef.current) // the user's hotkeys (Settings → Горячие клавиши)
      if (!cmd) return
      e.preventDefault()
      cmd.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // bedrock://open?file=…, new, daily, unique, search (from other programs) and web links for the built-in browser
  const outside = useRef({ uri: (_url: string) => {}, web: (_url: string) => {} })
  outside.current.uri = async (url) => {
    const a = parseUri(url)
    if (!a) return
    // x-callback-url: tell the calling program how it went (a non-web address only after the person agrees)
    const answer = async (ok: boolean, result: Record<string, string> = {}) => {
      const to = callbackUrl((ok ? a.xSuccess : a.xError) ?? '', result)
      if (!to) return
      if (/^https?:/i.test(to)) return void window.bedrock.openInBrowser(to)
      if (await confirmDialog({ title: tx('Вернуться в программу?'), message: tx("Ссылка просит открыть «{0}».", to.slice(0, 200)), confirmLabel: tx('Открыть') })) void window.bedrock.openCallback(to).catch(() => {})
    }
    const fail = (message: string) => (notify(message), void answer(false, { errorMessage: message }))
    if (a.action === 'choose-vault') return void showModal((close) => <ManageVaults onClose={close} />)
    if (a.vault && a.vault !== config.vaultId) {
      // another vault this computer knows: switch to it and finish the link there
      const other = (await window.bedrock.listVaults()).find((v) => v.vaultId === a.vault || v.label === a.vault)
      if (!other) return fail(tx("Хранилище «{0}» не подключено на этом компьютере", a.vault))
      if (!other.active) {
        sessionStorage.setItem(PENDING_URI, url)
        return void window.bedrock.switchVault(other.id)
      }
    }
    // another program asks to write into the vault: the person decides
    if (writesVault(a) && !(await confirmDialog({ title: tx('Изменить хранилище?'), message: tx("Другая программа просит записать в заметку «{0}». Разрешить?", (a.action === 'new' && a.name) || tx('новая заметка')), confirmLabel: tx('Разрешить') }))) return fail(tx('Отклонено'))
    const waitScanned = () => Promise.race([vault.whenScanned(), new Promise<void>((r) => setTimeout(r, 3000))])
    const show = (id: string, line: number | undefined, pane?: PaneType) => {
      if (pane === 'window') void window.bedrock.openWindow({ kind: 'note', id })
      else if (pane === 'split') openInSplit({ kind: 'note', id })
      else openNote(id, line, pane === 'tab' ? true : undefined)
    }
    if (a.action === 'open') {
      let id = vault.resolve(a.file.replace(/\.md$/, ''))
      if (!id) {
        await waitScanned()
        id = vault.resolve(a.file.replace(/\.md$/, ''))
      }
      if (!id) return fail(tx("В хранилище нет файла «{0}»", a.file))
      const line = a.heading ? headings(vault.text(id)).find((h) => h.text === a.heading)?.line : undefined
      show(id, line, a.paneType)
      void answer(true, { name: displayName(vault.entry(id)!.path), url })
    } else if (a.action === 'new') {
      const folder = a.folder ? `${a.folder.replace(/^\/+|\/+$/g, '')}/` : ''
      const findExisting = () => (a.name ? vault.idByPath(`${folder}${a.name}.md`) ?? (folder ? undefined : vault.resolve(a.name)) : undefined)
      let existing = findExisting()
      if ((a.append || a.overwrite) && a.name && !existing) {
        await waitScanned()
        existing = findExisting()
      }
      let id: string
      if (existing && (a.append || a.overwrite)) {
        id = existing
        const before = vault.text(id)
        vault.replaceText(id, a.overwrite ? (a.content ?? '') : `${before}${before && !before.endsWith('\n') ? '\n' : ''}${a.content ?? ''}`)
      } else {
        id = vault.newNote(folder || undefined, 'note', activePathRef.current)
        if (a.content) vault.replaceText(id, a.content)
        if (a.name) vault.rename(id, `${vault.entry(id)!.path.replace(/[^/]*$/, '')}${a.name}.md`)
      }
      if (!a.silent) show(id, undefined, a.paneType)
      void answer(true, { name: displayName(vault.entry(id)!.path) })
    } else if (a.action === 'search') {
      ctx.search(a.query)
      void answer(true)
    } else {
      commandsRef.current.find((c) => c.id === a.action)?.run() // daily, unique
      void answer(true)
    }
  }

  outside.current.web = (url) => (on('webviewer') ? setView({ kind: 'web', url }, true) : void window.open(url))
  // take queued bedrock:// links only after vault.start() loaded cached files (cold vaults also wait for whenScanned() above)
  useEffect(() => {
    if (!started) return
    const offUri = window.bedrock.onOpenUri((url) => outside.current.uri(url))
    const offShare = window.bedrock.onShare((share) => setPendingShare(share))
    return () => {
      offUri?.()
      offShare?.()
    }
  }, [started])
  useEffect(() => {
    const offWeb = window.bedrock.onOpenWebLink((url) => outside.current.web(url))
    return () => offWeb?.()
  }, [])

  const graphOpen = (n: GraphNode) => {
    if (n.kind === 'tag') {
      setQuery(`tag:${n.name}`)
      showPanel('search')
    } else open(n.path!)
  }

  const actions: Action[] = [
    { id: 'new', title: tx('Новая заметка (Ctrl+N)'), icon: FilePlus, run: () => createNote() },
    { id: 'daily', title: tx('Заметка на сегодня (Alt+D)'), icon: CalendarDays, run: openDaily },
    { id: 'graph', title: tx('Граф (Ctrl+G)'), icon: Waypoints, run: () => setView({ kind: 'graph' }), active: view?.kind === 'graph' },
    { id: 'palette', title: tx('Команды (Ctrl+P)'), icon: CommandIcon, run: () => setPalette('commands') },
    { id: 'appearance', title: tx('Внешний вид'), icon: Settings2, run: () => setSettingsOpen(true) },
    { id: 'new-canvas', title: tx('Новый холст'), icon: LayoutDashboard, run: () => createNote(undefined, 'canvas') },
    { id: 'new-base', title: tx('Новая база'), icon: Table, run: () => createNote(undefined, 'base') },
    { id: 'switcher', title: tx('Быстрый переход (Ctrl+O)'), icon: Search, run: () => setPalette('switcher') },
    { id: 'random', title: tx('Случайная заметка'), icon: Shuffle, run: () => commandsRef.current.find((c) => c.id === 'random')?.run() },
    { id: 'unique', title: tx('Уникальная заметка'), icon: Clock, run: () => commandsRef.current.find((c) => c.id === 'unique')?.run() },
    { id: 'workspaces', title: tx('Раскладки'), icon: LayoutGrid, run: () => setPalette('workspace-load') },
    { id: 'record', title: tx('Запись звука'), icon: Mic, run: () => commandsRef.current.find((c) => c.id === 'audio-record')?.run() },
    ...pluginRibbon().map((r) => ({ id: r.id, title: r.title, icon: r.icon, run: () => r.run(new MouseEvent('click')) })),
  ]

  const ACTION_PLUGIN: Record<string, CorePluginId> = { daily: 'daily', graph: 'graph', 'new-canvas': 'canvas', 'new-base': 'bases', unique: 'unique', random: 'random', switcher: 'switcher', workspaces: 'workspaces', record: 'recorder' }
  const shownActions = actions.filter((a) => (!ACTION_PLUGIN[a.id] || on(ACTION_PLUGIN[a.id])) && !(mobile && a.id === 'workspaces'))

  /** One tab's content: a note, canvas, base, attachment, graph… `isActive`: the tab whose editor the commands use. */
  const renderView = (pane: string, paneTabs: Tabs, pv: View | null, isActive: boolean) => {
    const { noteId, doc, current, attachment, canvas, base } = resolveView(pv)
    const paneReading = !!readingIn[pane]
    const paneBaseSource = !!baseSourceIn[pane]
    return (
      <div className="main-body">
        {pv?.kind === 'graph' && <Graph key="global" vault={vault} onOpen={graphOpen} />}
        {pv?.kind === 'web' && (
          <WebViewer
            key={pv.url}
            url={pv.url}
            onSave={(title, markdown) => {
              const id = vault.newNote(undefined, 'note', activePathRef.current)
              vault.replaceText(id, markdown)
              const folder = vault.entry(id)!.path.replace(/[^/]*$/, '')
              vault.rename(id, `${folder}${title.replace(/[\\/:*?"<>|#^[\]]/g, ' ').trim() || tx('Страница')}.md`)
              openNote(id, undefined, true)
            }}
            onTitle={bumpTitles}
            onBookmark={on('bookmarks') ? (url, title) => (vault.addBookmark({ kind: 'link', url, title: title || undefined }), notify(tx('Добавлено в закладки'), 'info')) : undefined}
          />
        )}
        {pv?.kind === 'local' && (
          <div className="pane">
            <div className="note-header">
              <button onClick={() => openNote(pv.id)}><Icon icon={ArrowLeft} /> {displayName(files.find((f) => f.id === pv.id)?.path ?? '')}</button>
              <span className="muted">{tx("Локальный граф")}</span>
            </div>
            <Graph key={`local-${pv.id}`} vault={vault} localId={pv.id} onOpen={graphOpen} />
          </div>
        )}
        {pv?.kind === 'note' && doc && current && (
          <div className="pane">
            <div className="note-header">
              <button title={tx("Левая панель")} onClick={() => setLeftOpen(!leftOpen)} aria-label={tx("Левая панель")} className="icon-btn"><Icon icon={PanelLeft} /></button>
              <span className="breadcrumb muted">{current.path.replace(/\.md$/, '').split('/').join(' / ')}</span>
              <span className="spacer" />
              <button
                title={vault.isBookmarked({ kind: 'note', id: current.id }) ? tx('Убрать из закладок') : tx('Добавить в закладки')}
                aria-label={tx("Закладка")}
                className={`icon-btn${vault.isBookmarked({ kind: 'note', id: current.id }) ? ' is-on' : ''}`}
                onClick={() => vault.toggleBookmark({ kind: 'note', id: current.id })}
              >
                <Icon icon={Bookmark} />
              </button>
              {historyButton(current.id)}
              {!vault.client.readOnly && githubConfig(vault) && (
                <button
                  title={tx('Создать GitHub Issue из заметки')}
                  aria-label={tx('Создать GitHub Issue')}
                  className="icon-btn"
                  onClick={() => showModal((close) => <GithubIssueDialog vault={vault} noteId={current.id} onClose={close} />)}
                >
                  <Icon icon={CircleDot} />
                </button>
              )}
              <button title={tx("Локальный граф")} onClick={() => paneTabs.navigate({ kind: 'local', id: current.id })}><Icon icon={Waypoints} />{tx(" Локальный граф")}</button>
              {!paneReading && (
                <button title={tx("Переключить Live Preview / исходный код")} onClick={() => setEditMode(editMode === 'live' ? 'source' : 'live')}>
                  {editMode === 'live' ? <><Icon icon={Code} />{tx(" Исходник")}</> : <><Icon icon={Sparkles} /> Live Preview</>}
                </button>
              )}
              <button
                title={tx("Чтение / редактирование (Ctrl+E). Ctrl+щелчок — открыть рядом")}
                onClick={(e) => (e.ctrlKey || e.metaKey ? setReadingOf(panes.split(pane, 'row'), !paneReading) : setReadingOf(pane, !paneReading))}
              >
                {paneReading ? <><Icon icon={PencilLine} />{tx(" Редактировать")}</> : <><Icon icon={BookOpen} />{tx(" Чтение")}</>}
              </button>
              <button title={tx("Правая панель")} onClick={() => setRightOpen(!rightOpen)} aria-label={tx("Правая панель")} className="icon-btn"><Icon icon={PanelRight} /></button>
            </div>
            <div className="note-scroll" data-path={current.path}>
              {editorSettings.inlineTitle && <InlineTitle key={current.path} path={current.path} rename={(path) => vault.rename(current.id, path)} />}
              <GddDriftBar vault={vault} noteId={current.id} />
              {paneReading ? (
                <Reader
                  doc={doc}
                  open={open}
                  embed={(t) => vault.embedSource(t, current.id)}
                  refreshKey={vault.version}
                  openDate={openDate}
                  readOnly={vault.client.readOnly}
                  onEdit={() => !vault.client.readOnly && setReadingOf(pane, false)}
                />
              ) : (
                <Editor id={current.id} doc={doc} awareness={vault.client.awareness} mode={editMode} host={host} notesKey={notesKey + vault.version} onView={isActive ? onViewOf(pane) : undefined} commands={allCommands} readOnly={vault.client.readOnly} />
              )}
              {editorSettings.backlinksInDoc && on('backlinks') && (
                <div className="note-footer-backlinks">
                  <Backlinks vault={vault} id={current.id} onOpen={openNote} compact />
                </div>
              )}
            </div>
          </div>
        )}
        {!pv && <div className="empty">{tx("Выберите заметку слева или создайте новую (Ctrl+N). Ctrl+O — быстрый переход, Ctrl+P — команды.")}</div>}
        {attachment && <AttachmentView path={attachment.path} sub={pv?.kind === 'note' ? pv.sub : undefined} vault={vault} onOpenNote={(id) => openNote(id)} />}
        {canvas && doc && noteId && (
          <div className="pane">
            <div className="note-header">
              <button title={tx("Левая панель")} onClick={() => setLeftOpen(!leftOpen)} aria-label={tx("Левая панель")} className="icon-btn"><Icon icon={PanelLeft} /></button>
              <span className="breadcrumb muted">{canvas.path.split('/').join(' / ')}</span>
              <span className="spacer" />
              {historyButton(noteId)}
            </div>
            <CanvasView key={noteId} id={noteId} doc={doc} vault={vault} awareness={vault.client.awareness} open={open} openFile={openNote} />
          </div>
        )}
        {base && doc && noteId && (
          <div className="pane">
            <div className="note-header">
              <button title={tx("Левая панель")} onClick={() => setLeftOpen(!leftOpen)} aria-label={tx("Левая панель")} className="icon-btn"><Icon icon={PanelLeft} /></button>
              <span className="breadcrumb muted">{base.path.split('/').join(' / ')}</span>
              <span className="spacer" />
              {historyButton(noteId)}
              <button title={tx("Показать YAML базы или её вид")} onClick={() => setBaseSourceIn((m) => ({ ...m, [pane]: !paneBaseSource }))}>
                {paneBaseSource ? <><Icon icon={Sparkles} />{tx(" Вид")}</> : <><Icon icon={Code} /> YAML</>}
              </button>
            </div>
            {paneBaseSource ? (
              <div className="note-scroll">
                <Editor id={noteId} doc={doc} awareness={vault.client.awareness} mode="source" host={host} notesKey={notesKey} onView={isActive ? onViewOf(pane) : undefined} />
              </div>
            ) : (
              <BaseFile key={noteId} doc={doc} vault={vault} selfPath={base.path} open={open} openFile={openNote} />
            )}
          </div>
        )}
        {pv?.kind === 'note' && !doc && !attachment && <div className="empty">{tx("Файл удалён")}</div>}
      </div>
    )
  }

  const swipeRef = useRef<{ x: number; y: number } | null>(null)
  const onTouchStartApp = (e: React.TouchEvent) => {
    if (!mobile || e.touches.length !== 1) {
      swipeRef.current = null
      return
    }
    const target = e.target as HTMLElement | null
    if (!leftOpen && !rightOpen && target?.closest('.canvas, .graph, .leaflet-container')) {
      swipeRef.current = null
      return
    }
    swipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }
  const onTouchEndApp = (e: React.TouchEvent) => {
    const start = swipeRef.current
    swipeRef.current = null
    if (!mobile || !start || !e.changedTouches.length) return
    const t = e.changedTouches[0]
    const action = classifyDrawerSwipe({ startX: start.x, dx: t.clientX - start.x, dy: t.clientY - start.y, width: window.innerWidth, leftOpen, rightOpen })
    if (action === 'open-left') (setLeftOpen(true), setRightOpen(false))
    else if (action === 'open-right') (setRightOpen(true), setLeftOpen(false))
    else if (action === 'close-left') setLeftOpen(false)
    else if (action === 'close-right') setRightOpen(false)
  }

  // Android Back button: close modals/sheets/drawers first, then navigate back in active tab history.
  const backState = useRef({ modal: false, palette: false, tabSwitcherOpen: false, leftOpen: false, rightOpen: false })
  backState.current = { modal: !!modal, palette: !!palette, tabSwitcherOpen, leftOpen, rightOpen }
  useBackHandler(
    true,
    useCallback(() => {
      const s = backState.current
      if (s.modal) return (setModal(null), true)
      if (s.palette) return (setPalette(null), true)
      if (s.tabSwitcherOpen) return (setTabSwitcherOpen(false), true)
      if (s.leftOpen || s.rightOpen) return (setLeftOpen(false), setRightOpen(false), true)
      if (tabsRef.current.canBack) return (tabsRef.current.back(), true)
      return false
    }, []),
  )

  const openMobileMenu = (e: React.MouseEvent, pane: string, paneTabs: Tabs, pv: View | null) => {
    const { noteId: pid, current: cur, canvas: cv, base: bs } = resolveView(pv)
    const paneReading = !!readingIn[pane]
    const items: MenuItem[] = []
    if (paneTabs.canForward) items.push({ label: tx('Вперёд'), icon: ArrowRight, run: paneTabs.forward })
    if (cur) {
      const bookmarked = vault.isBookmarked({ kind: 'note', id: cur.id })
      items.push(
        { label: bookmarked ? tx('Убрать из закладок') : tx('Добавить в закладки'), icon: Bookmark, run: () => vault.toggleBookmark({ kind: 'note', id: cur.id }) },
        ...(!paneReading
          ? [
              { label: editMode === 'live' ? tx('Исходный код') : 'Live Preview', icon: editMode === 'live' ? Code : Sparkles, run: () => setEditMode(editMode === 'live' ? 'source' : 'live') },
              { label: tx('Поиск в заметке'), icon: Search, run: () => { const v = activeEditor(); if (v) openSearchPanel(v) } },
            ]
          : []),
        ...(on('graph') ? [{ label: tx('Локальный граф'), icon: Waypoints, run: () => paneTabs.navigate({ kind: 'local', id: cur.id }) }] : []),
        ...(on('history') ? [{ label: tx('История версий'), icon: History, run: () => setHistoryFor(cur.id) }] : []),
        ...(!vault.client.readOnly && githubConfig(vault)
          ? [{ label: tx('Создать GitHub Issue из заметки'), icon: CircleDot, run: () => showModal((close) => <GithubIssueDialog vault={vault} noteId={cur.id} onClose={close} />) }]
          : []),
        ...(on('slides') ? [{ label: tx('Слайды'), icon: Presentation, run: () => showModal((close) => <Slides text={vault.text(cur.id)} embed={embed} onClose={close} open={open} />) }] : []),
        { separator: true },
        { label: tx('Переименовать'), icon: Pencil, run: focusTitle },
        { label: tx('Переместить в…'), icon: FolderInput, run: () => showModal((close) => <MoveDialog vault={vault} keys={[cur.id]} onClose={close} />) },
        { label: tx('Удалить'), icon: Trash2, danger: true, run: () => void remove(cur.id, cur.path) },
      )
    } else if ((cv || bs) && pid) {
      const entry = cv ?? bs!
      items.push(
        ...(on('history') ? [{ label: tx('История версий'), icon: History, run: () => setHistoryFor(pid) }] : []),
        { label: tx('Переместить в…'), icon: FolderInput, run: () => showModal((close) => <MoveDialog vault={vault} keys={[pid]} onClose={close} />) },
        { label: tx('Удалить'), icon: Trash2, danger: true, run: () => void remove(pid, entry.path) },
      )
    }
    if (items.length) items.push({ separator: true })
    items.push(
      { label: tx('Настройки хранилища'), icon: Settings2, run: () => setVaultSettingsOpen(true) },
      { label: tx('Внешний вид'), icon: Sparkles, run: () => setSettingsOpen(true) },
    )
    showContextMenu(e, items)
  }

  /** Compact Frost-and-slate top bar for phone layout (replaces TabBar + note-header). */
  const renderMobileHeader = (pane: string, paneTabs: Tabs, pv: View | null) => {
    const { noteId: pid, current: cur, canvas: cv, base: bs, attachment: att } = resolveView(pv)
    const paneReading = !!readingIn[pane]
    const paneBaseSource = !!baseSourceIn[pane]
    const fullPath = cur?.path ?? cv?.path ?? bs?.path ?? att?.path ?? ''
    const folderPart = fullPath.includes('/') ? fullPath.slice(0, fullPath.lastIndexOf('/')).split('/').join(' / ') : ''
    const notePeers = pid ? peers.filter((p) => p.doc === pid) : []
    const hasUnread = unread().length > 0
    return (
      <header className="mobile-header">
        <button type="button" className="icon-btn mobile-drawer-btn" title={tx('Левая панель')} aria-label={tx('Левая панель')} onClick={toggleLeft}>
          <Icon icon={PanelLeft} size={19} />
          <span className={`dot mobile-status-dot ${vault.client.status}`} aria-label={STATUS[vault.client.status]} />
        </button>
        {pv?.kind === 'local' ? (
          <button type="button" className="mobile-title-btn" onClick={() => openNote(pv.id)}>
            <span className="mobile-title-row">
              <Icon icon={ArrowLeft} size={15} />
              <span className="mobile-title-text">{tabTitle(pv, vault)}</span>
            </span>
          </button>
        ) : (
          <button type="button" className="mobile-title-btn" onClick={() => setPalette('switcher')} title={tx('Быстрый переход')}>
            <span className="mobile-title-row">
              <span className="mobile-title-text">{tabTitle(pv, vault)}</span>
              {vault.client.readOnly && <span className="badge">{tx('чтение')}</span>}
            </span>
            {folderPart && <span className="mobile-title-sub muted">{folderPart}</span>}
          </button>
        )}
        {notePeers.length > 0 && <Avatars peers={notePeers} onFollow={toggleFollow} following={following} />}
        {cur && (
          <button
            type="button"
            className={`icon-btn${paneReading ? ' is-on' : ''}`}
            title={paneReading ? tx('Редактировать') : tx('Чтение')}
            aria-label={paneReading ? tx('Редактировать') : tx('Чтение')}
            onClick={() => setReadingOf(pane, !paneReading)}
          >
            <Icon icon={paneReading ? PencilLine : BookOpen} size={18} />
          </button>
        )}
        {bs && (
          <button
            type="button"
            className={`icon-btn${paneBaseSource ? ' is-on' : ''}`}
            title={tx('Показать YAML базы или её вид')}
            aria-label={paneBaseSource ? tx('Вид') : 'YAML'}
            onClick={() => setBaseSourceIn((m) => ({ ...m, [pane]: !paneBaseSource }))}
          >
            <Icon icon={paneBaseSource ? Sparkles : Code} size={18} />
          </button>
        )}
        <button type="button" className="icon-btn" title={tx('Ещё')} aria-label={tx('Ещё')} onClick={(e) => openMobileMenu(e, pane, paneTabs, pv)}>
          <Icon icon={EllipsisVertical} size={18} />
        </button>
        <button type="button" className="icon-btn mobile-drawer-btn" title={tx('Правая панель')} aria-label={tx('Правая панель')} onClick={toggleRight}>
          <Icon icon={PanelRight} size={19} />
          {hasUnread && <span className="mobile-unread-dot" />}
        </button>
      </header>
    )
  }

  const renderPane = (pane: string) => {
    const paneTabs = panes.tabsOf(pane)
    const stacked = !mobile && paneTabs.stacked && paneTabs.tabs.length > 1
    return (
      <div
        key={pane}
        className={`main${panes.count > 1 && pane === activePane ? ' active-pane' : ''}`}
        onPointerDownCapture={() => panes.setActive(pane)}
        onFocusCapture={(e) => {
          panes.setActive(pane)
          if ((e.target as HTMLElement | null)?.closest('.editor .cm-content')) setEditorFocused(true)
        }}
        onBlurCapture={(e) => {
          if ((e.target as HTMLElement | null)?.closest('.editor .cm-content')) {
            const next = e.relatedTarget as HTMLElement | null
            if (!next?.closest('.editor .cm-content, .editor-toolbar')) setEditorFocused(false)
          }
        }}
      >
        {mobile ? (
          renderMobileHeader(pane, paneTabs, paneTabs.view)
        ) : (
          <TabBar
            tabs={paneTabs}
            title={(v) => tabTitle(v, vault)}
            onSplit={(dir) => void panes.split(pane, dir)}
            onClosePane={panes.count > 1 ? () => panes.closePane(pane) : undefined}
            onTransfer={(from, index, toIndex) => panes.transfer(from, index, pane, toIndex)}
            onOpenFile={(id) => paneTabs.navigate({ kind: 'note', id }, true)}
          />
        )}
        {stacked ? (
          // Obsidian's stacked tabs: every tab side by side, the active one in full width, the others as narrow spines
          <div className="stacked">
            {paneTabs.tabs.map((t, i) => (
              <section key={t.key} className={`stack-col${i === paneTabs.active ? ' active' : ''}`} onPointerDownCapture={() => i !== paneTabs.active && paneTabs.select(i)}>
                <div className="stack-spine" title={tabTitle(t.view, vault)}>{tabTitle(t.view, vault)}</div>
                {renderView(pane, paneTabs, t.view, i === paneTabs.active)}
              </section>
            ))}
          </div>
        ) : (
          renderView(pane, paneTabs, paneTabs.view, true)
        )}
      </div>
    )
  }

  const paletteFor = (kind: 'workspace-load' | 'workspace-delete') => (
    <Palette
      placeholder={kind === 'workspace-load' ? tx('Открыть раскладку…') : tx('Удалить раскладку…')}
      items={Object.keys(workspaces()).map((name) => ({ id: name, label: name }))}
      onPick={(item) => (kind === 'workspace-load' ? loadWorkspace(item.id) : deleteWorkspace(item.id))}
      onClose={() => setPalette(null)}
    />
  )

  const showEditorToolbar = mobile && !!current && !reading && !vault.client.readOnly && (kbOpen || editorFocused)

  return (
    <div
      className={`app${mobile ? ' is-mobile' : ''}${mobile && leftOpen ? ' drawer-left-open' : ''}${mobile && rightOpen ? ' drawer-right-open' : ''}${kbOpen ? ' kb-open' : ''}`}
      style={mobile ? undefined : { gridTemplateColumns: `${ribbonOpen ? '40px' : '0'} ${leftOpen ? `${sideWidths.left}px` : '0'} minmax(0, 1fr) ${rightOpen ? `${sideWidths.right}px` : '0'}` }}
      onTouchStart={mobile ? onTouchStartApp : undefined}
      onTouchEnd={mobile ? onTouchEndApp : undefined}
    >
      {mobile && (leftOpen || rightOpen) && (
        <div className="drawer-backdrop" onClick={() => (setLeftOpen(false), setRightOpen(false))} aria-hidden="true" />
      )}

      <nav className="ribbon" aria-label={tx('Лента действий')}>
        {mobile && (
          <button type="button" className="icon-btn mobile-nav-btn" title={tx('Назад')} aria-label={tx('Назад')} disabled={!tabs.canBack} onClick={tabs.back}>
            <Icon icon={ArrowLeft} size={18} />
          </button>
        )}
        <ActionsBar actions={shownActions} />
        {mobile && (
          <button
            type="button"
            className="icon-btn mobile-tabs-btn"
            title={tx('Вкладки ({0})', tabs.tabs.length)}
            aria-label={tx('Вкладки')}
            onClick={() => setTabSwitcherOpen(true)}
          >
            <span className="mobile-tabs-count">{tabs.tabs.length}</span>
          </button>
        )}
      </nav>

      <aside className="sidebar left">
        <div className="sidebar-head">
          <SidebarTabs side="left" ids={sides.left} panels={panelMap} active={leftActive} onSelect={setLeftTab} onMove={movePanelTo} />
          {mobile && (
            <button type="button" className="icon-btn drawer-close" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={() => setLeftOpen(false)}>
              <Icon icon={X} size={18} />
            </button>
          )}
        </div>
        <div className="sidebar-body">{leftActive && panelMap.get(leftActive)?.render()}</div>
        <VaultPanel name={config.vaultId} status={vault.client.status} switcher={<VaultSwitcher />} onSettings={() => (closeDrawers(), setVaultSettingsOpen(true))} onConnection={() => (closeDrawers(), onConnectionSettings())} />
        {!mobile && leftOpen && <div className="sidebar-resizer right" onMouseDown={(e) => startSideResize('left', e)} />}
      </aside>

      <main className="workspace">
        {mobile ? renderPane(activePane) : <LayoutView node={panes.layout} render={renderPane} resize={panes.resize} />}
        {mobile && (
          <div className="mobile-floating-indicators">
            <RecordingIndicator ctx={ctx} />
            <FollowIndicator ctx={ctx} />
          </div>
        )}
      </main>

      {showEditorToolbar && <EditorToolbar getView={activeEditor} />}

      <aside className="sidebar right">
        {!mobile && rightOpen && <div className="sidebar-resizer left" onMouseDown={(e) => startSideResize('right', e)} />}
        <div className="sidebar-head">
          <SidebarTabs side="right" ids={sides.right} panels={panelMap} active={rightActive} onSelect={setRightTab} onMove={movePanelTo} />
          {mobile && (
            <button type="button" className="icon-btn drawer-close" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={() => setRightOpen(false)}>
              <Icon icon={X} size={18} />
            </button>
          )}
        </div>
        <div className="sidebar-body">{rightActive && panelMap.get(rightActive)?.render()}</div>
      </aside>

      {!mobile && (
        <footer className="status">
          <UpdateBanner />
          <span className={`dot ${vault.client.status}`} />
          {STATUS[vault.client.status]}
          {vault.client.readOnly && <span className="badge" title={tx("Ваш ключ даёт только просмотр: правки не отправляются")}>{tx("только чтение")}</span>}
          <span className="spacer" />
          {current && editorSettings.showModeInStatus && <span className="muted">{reading ? tx('Чтение') : editMode === 'live' ? 'Live Preview' : tx('Исходный код')}</span>}
          {noteId && vault.lastEdit(noteId) && <span className="muted" title={tx("Кто правил последним")}>{tx("Изменил(а): ")}{vault.lastEdit(noteId)!.by}, {new Date(vault.lastEdit(noteId)!.at).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}
          <RecordingIndicator ctx={ctx} />
          {current && on('wordcount') && <NoteStats vault={vault} id={current.id} onBacklinks={() => showPanel('backlinks')} selection={() => {
            const v = activeEditor()
            return v ? v.state.selection.ranges.map((r) => v.state.sliceDoc(r.from, r.to)).join('\n') : ''
          }} />}
          <PluginStatusItems />
          <FollowIndicator ctx={ctx} />
          <Avatars peers={peers} withNames onFollow={toggleFollow} following={following} />
        </footer>
      )}

      {tabSwitcherOpen && (
        <TabSwitcher
          tabs={tabs}
          title={(v) => tabTitle(v, vault)}
          detail={(v) => (v?.kind === 'note' ? vault.entry(v.id)?.path : v?.kind === 'web' ? v.url : undefined)}
          onReopen={panes.reopenClosed}
          onClose={() => setTabSwitcherOpen(false)}
        />
      )}

      {settingsOpen && <Appearance onClose={() => setSettingsOpen(false)} vault={vault} commands={commands} initial={settingsOpen === 'server' ? 'server' : undefined} />}
      {pendingShare && (
        <ShareDialog
          share={pendingShare}
          vault={vault}
          activeNote={current ? { id: current.id, path: current.path } : null}
          canDaily={on('daily')}
          onOpen={(id) => openNote(id, undefined, false)}
          onClose={() => {
            setPendingShare(null)
            void window.bedrock.clearShareCache()
          }}
        />
      )}
      {historyFor && <HistoryDialog vault={vault} id={historyFor} onClose={() => setHistoryFor(null)} />}
      {vaultSettingsOpen && <VaultSettingsDialog vault={vault} onClose={() => setVaultSettingsOpen(false)} />}
      {modal?.render(() => setModal(null))}
      {on('preview') && <HoverPreview vault={vault} open={open} />}
      {palette === 'templates' && (
        <Palette
          placeholder={tx("Шаблон из папки «{0}»…", vault.settings().templateFolder)}
          items={vault.templates().map((t) => ({ id: t.id, label: displayName(t.path) }))}
          onPick={(item) => insertTemplate(item.id)}
          onClose={() => setPalette(null)}
        />
      )}
      {palette === 'commands' && (
        <Palette placeholder={tx("Введите команду…")} items={commands.map((c) => ({ ...c, hotkey: hotkeysOf(c, getOverrides()).map((k) => displayHotkey(k)).join(', ') || undefined }))} recentKey="bedrock.recent.commands" pinKey="bedrock.pinned.commands" onPick={(item) => commands.find((c) => c.id === item.id)?.run()} onClose={() => setPalette(null)} />
      )}
      {palette === 'switcher' && (
        <Palette
          placeholder={tx("Найти или создать заметку…")}
          items={switcherItems(vault)}
          recentKey="bedrock.recent.files"
          onPick={(item, inNewTab, split) => {
            if (item.id.startsWith('unresolved:')) {
              const id = vault.resolve(item.id.slice('unresolved:'.length), true)
              if (id) {
                if (split) openInSplit({ kind: 'note', id })
                else openNote(id, undefined, inNewTab || undefined)
              }
              return
            }
            if (split) openInSplit({ kind: 'note', id: item.id })
            else openNote(item.id, undefined, inNewTab || undefined)
          }}
          onCreate={(name) => open(name)}
          onClose={() => setPalette(null)}
        />
      )}
      {(palette === 'workspace-load' || palette === 'workspace-delete') && paletteFor(palette)}
    </div>
  )
}

/** A small "name it" dialog (Electron has no window.prompt). */
function NameDialog({ title, placeholder, initial = '', onOk, onClose }: { title: string; placeholder?: string; initial?: string; onOk: (value: string) => void; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  const [value, setValue] = useState(initial)
  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={(e) => (e.preventDefault(), value.trim() && onOk(value.trim()))}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <input autoFocus value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onClose()} />
        <button className="btn-primary" type="submit" disabled={!value.trim()}>{tx("Сохранить")}</button>
      </form>
    </div>
  )
}

/** Frost-and-slate dialog for Android "Share to Bedrock" (text, URLs, images, PDFs). */
function ShareDialog({
  share,
  vault,
  activeNote,
  canDaily,
  onOpen,
  onClose,
}: {
  share: SharedContent
  vault: Vault
  activeNote: { id: string; path: string } | null
  canDaily: boolean
  onOpen: (id: string) => void
  onClose: () => void
}) {
  useBackHandler(true, () => (onClose(), true))
  const fallbackTitle = tx('Заметка {0}', formatDate(new Date(), 'YYYY-MM-DD HH-mm'))
  const initial = useMemo(() => formatSharedNote(share, [], fallbackTitle), [share, fallbackTitle])
  const hasText = !!(share.text?.trim() || share.subject?.trim())
  const hasFiles = share.files.length > 0
  type Mode = 'new' | 'active' | 'daily' | 'attachment'
  const [mode, setMode] = useState<Mode>(() => (hasFiles && !hasText ? 'attachment' : 'new'))
  const [title, setTitle] = useState(initial.title)
  const [busy, setBusy] = useState(false)

  const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`)

  const renameFree = (id: string, folder: string, base: string) => {
    const clean = base.replace(/[\\/:*?"<>|#^[\]]/g, ' ').trim() || fallbackTitle
    if (!vault.rename(id, `${folder}${clean}.md`)) return
    for (let i = 2; i < 100; i++) {
      if (!vault.rename(id, `${folder}${clean} ${i}.md`)) return
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const saveFiles = async (fromPath?: string): Promise<string[]> => {
        const saved: string[] = []
        for (const f of share.files) {
          const bytes = await window.bedrock.readSharedFile(f.uri)
          if (!bytes) continue
          const path = await vault.saveAttachment(f.name, bytes, fromPath)
          if (path) saved.push(path)
        }
        return saved
      }

      if (mode === 'attachment') {
        const saved = await saveFiles(activeNote?.path)
        if (!saved.length) return void notify(tx('Не удалось сохранить вложение'))
        notify(saved.length === 1 ? tx('Сохранено вложение: {0}', saved[0]) : tx('Сохранено вложений: {0}', saved.length), 'info')
        if (saved.length === 1) {
          const attId = vault.idByPath(saved[0])
          if (attId) onOpen(attId)
        }
        onClose()
        return
      }

      if (mode === 'new') {
        const id = vault.newNote(undefined, 'note', activeNote?.path)
        const notePath = vault.entry(id)?.path ?? ''
        const saved = await saveFiles(notePath)
        const embeds = saved.map((p) => `!${vault.linkTo(p, notePath)}`)
        const { body } = formatSharedNote(share, embeds, fallbackTitle)
        if (body) vault.replaceText(id, body)
        const folder = notePath.replace(/[^/]*$/, '')
        renameFree(id, folder, title)
        onOpen(id)
        notify(tx('Сохранено в заметку'), 'info')
        onClose()
        return
      }

      let targetId: string | null = mode === 'active' ? (activeNote?.id ?? null) : null
      if (mode === 'daily') targetId = (await vault.dailyNote()) ?? null
      if (!targetId) return void notify(tx('Не удалось открыть целевую заметку'))
      const targetPath = vault.entry(targetId)?.path ?? ''
      const saved = await saveFiles(targetPath)
      const embeds = saved.map((p) => `!${vault.linkTo(p, targetPath)}`)
      const { body } = formatSharedNote(share, embeds, fallbackTitle)
      if (body) {
        const before = vault.text(targetId)
        vault.replaceText(targetId, `${before}${before && !before.endsWith('\n') ? '\n\n' : ''}${body}`)
      }
      onOpen(targetId)
      notify(tx('Добавлено в заметку'), 'info')
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal share-dialog" onSubmit={save}>
        <div className="modal-head">
          <h2>{tx('Сохранить в Bedrock')}</h2>
          <button type="button" onClick={onClose} disabled={busy} title={tx('Закрыть')} aria-label={tx('Закрыть')}>
            <Icon icon={X} />
          </button>
        </div>
        {(share.subject || share.text) && (
          <div className="share-preview">
            {share.subject && <strong>{share.subject}</strong>}
            {share.text && <p>{share.text}</p>}
          </div>
        )}
        {hasFiles && (
          <div className="share-files">
            {share.files.map((f, i) => (
              <span key={i} className="share-file-chip">
                {f.name} <small className="muted">· {formatBytes(f.size)}</small>
              </span>
            ))}
          </div>
        )}
        <div className="share-modes" role="radiogroup" aria-label={tx('Куда сохранить')}>
          <label className={`share-mode${mode === 'new' ? ' is-on' : ''}`}>
            <input type="radio" name="share-mode" checked={mode === 'new'} onChange={() => setMode('new')} />
            <span>{tx('Новая заметка')}</span>
          </label>
          {activeNote && (
            <label className={`share-mode${mode === 'active' ? ' is-on' : ''}`}>
              <input type="radio" name="share-mode" checked={mode === 'active'} onChange={() => setMode('active')} />
              <span>{tx('В текущую: {0}', displayName(activeNote.path))}</span>
            </label>
          )}
          {canDaily && (
            <label className={`share-mode${mode === 'daily' ? ' is-on' : ''}`}>
              <input type="radio" name="share-mode" checked={mode === 'daily'} onChange={() => setMode('daily')} />
              <span>{tx('В заметку на сегодня')}</span>
            </label>
          )}
          {hasFiles && (
            <label className={`share-mode${mode === 'attachment' ? ' is-on' : ''}`}>
              <input type="radio" name="share-mode" checked={mode === 'attachment'} onChange={() => setMode('attachment')} />
              <span>{tx('Только как вложение')}</span>
            </label>
          )}
        </div>
        {mode === 'new' && (
          <label className="share-title-field">
            <span className="muted">{tx('Название заметки')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={fallbackTitle} />
          </label>
        )}
        <div className="row-actions">
          <button type="button" onClick={onClose} disabled={busy}>{tx('Отмена')}</button>
          <button className="btn-primary" type="submit" disabled={busy || (mode === 'new' && !title.trim())}>
            {busy ? tx('Сохранение…') : tx('Сохранить')}
          </button>
        </div>
      </form>
    </div>
  )
}

function jump(view: EditorView, line: number) {
  const target = view.state.doc.line(Math.min(line + 1, view.state.doc.lines))
  view.dispatch({ selection: { anchor: target.from }, effects: EditorView.scrollIntoView(target.from, { y: 'center' }) })
  view.focus()
}

function focusTitle() {
  const title = document.querySelector<HTMLInputElement>('.inline-title')
  title?.focus()
  title?.select()
}

function NoteStats({ vault, id, onBacklinks, selection }: { vault: Vault; id: string; onBacklinks: () => void; selection: () => string }) {
  const text = vault.text(id)
  // Word Count: the selection's numbers while something is selected (as in Obsidian)
  const [selected, setSelected] = useState('')
  useEffect(() => {
    const read = () => setSelected(selection())
    document.addEventListener('selectionchange', read)
    document.addEventListener('keyup', read)
    return () => {
      document.removeEventListener('selectionchange', read)
      document.removeEventListener('keyup', read)
    }
  }, [selection])
  const counted = selected || text
  return (
    <span className="stats">
      <span className="clickable" onClick={onBacklinks}>{tx("Обратных ссылок: ")}{vault.backlinkCount(id)}</span>{tx(" · Свойств: ")}{propertyCount(text)}
      {selected ? tx(" · Выделено слов: ") : tx(" · Слов: ")}
      {countWords(counted).toLocaleString(LOCALE)}{tx(" · Символов: ")}{countCharacters(counted).toLocaleString(LOCALE)}
    </span>
  )
}


/** The note's name above its text; editing it renames the file. */
function InlineTitle({ path, rename }: { path: string; rename: (path: string) => string | null }) {
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
  const [value, setValue] = useState(displayName(path))
  const commit = () => {
    if (value.trim() === displayName(path)) return
    const problem = rename(`${folder}${value.trim()}.md`)
    if (problem) {
      notify(problem)
      setValue(displayName(path))
    }
  }
  return (
    <input
      className="inline-title"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

function tabTitle(view: View | null, vault: Vault): string {
  if (!view) return tx('Новая вкладка')
  if (view.kind === 'graph') return tx('Граф')
  if (view.kind === 'web') return webTitles.get(view.url) || view.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]
  const label = vault.noteTitle(view.id) || displayName(vault.entry(view.id)?.path ?? '')
  return view.kind === 'local' ? tx("Граф: {0}", label) : label
}

/** An attachment opened from the file tree: picture, PDF.js viewer, audio or video. */
function AttachmentView({ path, sub, vault, onOpenNote }: { path: string; sub?: string; vault: Vault; onOpenNote: (id: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const media = mediaKind(path)
  const url = media && media !== 'pdf' ? fileUrl(path) : ''
  useEffect(() => {
    if (url && media && media !== 'pdf') host.current?.replaceChildren(mediaElement(url, media))
  }, [url, media])
  if (!media) return <OtherFileView path={path} />
  return (
    <div className="pane">
      <div className="note-header">
        <span className="breadcrumb muted">{path.split('/').join(' / ')}</span>
      </div>
      {media === 'pdf' ? <PdfViewer path={path} sub={sub} vault={vault} onOpenNote={onOpenNote} /> : <div className="attachment-view" ref={host} />}
    </div>
  )
}
