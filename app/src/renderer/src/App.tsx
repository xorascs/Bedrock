import { EditorView } from '@codemirror/view'
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AccountInfo, Config } from '../../preload/index.ts'
import { Appearance, useAppearance, VaultSettingsDialog } from './Appearance'
import { HoverPreview } from './HoverPreview'
import { mountEmbed } from './Embeds'
import { mediaElement, setWidgetMounter } from './markdown'
import type { AppCtx, Command } from './appContext'
import { type Action, ActionsBar, type Panel, SidebarTabs, VaultPanel } from './Sidebars'
import { movePanel, normalizeSides, type Sides } from './sideLayout'
import { LayoutView, TabBar, type Tabs, usePanes, type View } from './Tabs'
import { fillTemplate, formatDate } from './templates'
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
import { parseUri, windowMode } from './uri'
import { ManageVaults, VaultSwitcher } from './VaultSwitcher'
import { WebViewer } from './WebViewer'
import { OutsideFileView } from './OutsideFileView'
import { collabCommands, collabPanels, FollowIndicator } from './Collab'
import { toggleFollow, useFollowing } from './follow'
import { startCollab, subscribeUnread, unread } from './mentions'
import { pluginCommands, startPlugins } from './plugins'
import { PluginStatusItems, pluginSidePanels, usePlugins } from './PluginsSettings'
import { FootnotesView, Slides } from './Slides'
import { audioCommands, RecordingIndicator } from './AudioRecorder'
import { vaultLinkHost } from './linkHost'
import { markdownCommands } from './markdownCommands'
import { composerCommands } from './NoteComposer'
import { OutlineView } from './OutlineView'
import { PropertiesView } from './PropertiesView'
import { bindPropertyTypes, localDate } from './propertyTypes'
import { renderQueryBlock, searchCommands, SearchView } from './SearchView'
import { TagsView } from './TagsView'
import { countCharacters, countWords } from './wordCount'
import { registerCodeBlock } from './markdown'
import { explorerCommands, OtherFileView } from './Explorer'
import { getEditorSettings, useEditorSettings } from './editorSettings'
import { foldCommands } from './folding'
import { Graph } from './Graph'
import { HistoryDialog } from './History'
import { PublishDialog } from './PublishDialog'
import { displayName, type GraphNode, headings } from './links'
import type { LinkHost } from './livePreview'
import { applyTemplateProperties, propertyCount, readFrontmatter } from './properties'
import { Palette, rememberRecent, switcherItems } from './Palette'
import { Avatars, Backlinks, BookmarksPanel, FileTree, OutgoingLinks, TrashPanel } from './Panels'
import { Reader } from './Reader'
import { ArrowLeft, BookOpen, Bookmark, CalendarDays, Clock, Code, Command as CommandIcon, Copy, ExternalLink, FilePlus, Folder, Hash, History, LayoutDashboard, LayoutGrid, Link2, ListTree, Minus, Superscript, Tags, PanelLeft, PanelRight, PencilLine, Search, Settings2, Shuffle, Sparkles, Square, Table, Trash2, Waypoints, X } from 'lucide'
import { Icon } from './Icon'
import { BaseFile } from './BaseView'
import { CanvasView } from './CanvasView'
import { docKind, type DocKind, fileUrl, mediaKind, Vault } from './vault'
import { LOCALE, tx } from './i18n.ts'

export function App() {
  useAppearance()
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
  else if (withKey || (!account.available && (!config || config.needsSignIn))) screen = <Setup initial={config} onCancel={account.available ? () => setWithKey(false) : undefined} />
  else if (!account.account && (!config || config.needsSignIn)) screen = <SignIn onKey={() => setWithKey(true)} />
  else if (!config) screen = <ChooseFolder account={account.account!} />
  else screen = <Workspace config={config} popout={popout} />
  return (
    <>
      <TitleBar subtitle={config && screen && !withKey ? config.vaultId : undefined} />
      <div className="shell">{screen}</div>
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
      <h1>Bedrock</h1>
      <p className="muted">{tx('Войдите, чтобы работать с командой над общими заметками.')}</p>
      <button type="submit" onClick={signIn} disabled={waiting}>{waiting ? tx('Продолжите в браузере…') : tx('Войти через Google')}</button>
      {error && <p className="error">{tx(error)}</p>}
      <button type="button" className="secondary" onClick={onKey}>{tx('Свой сервер и ключ доступа')}</button>
    </div>
  )
}

/** Right after signing in: where the vault lives on this computer. Server and vault: defaults, changed in Settings → Server. */
function ChooseFolder({ account }: { account: { email: string; name: string } }) {
  const [error, setError] = useState('')
  const [server, setServer] = useState(DEFAULT_SERVER)
  async function choose() {
    const vaultPath = await window.bedrock.pickFolder()
    if (!vaultPath) return
    const problem = await window.bedrock.setConfig({ vaultPath, serverUrl: server, vaultId: 'main', userName: account.name || account.email })
    if (problem) setError(problem)
    else void window.bedrock.reload()
  }
  return (
    <div className="setup">
      <h1>{tx('Папка хранилища')}</h1>
      <p className="muted">{tx('Вы вошли как ')}{account.email}. {tx('Выберите папку на этом компьютере: в ней будут заметки, общие с командой. Подойдёт пустая или ваша папка Obsidian.')}</p>
      {!DEFAULT_SERVER && (
        <label>
          {tx('Адрес сервера')}
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://…" />
        </label>
      )}
      <button type="submit" onClick={choose}>{tx('Выбрать папку…')}</button>
      {error && <p className="error">{tx(error)}</p>}
      <p className="muted">{tx('Сервер и хранилище меняются в Настройках → Сервер.')}</p>
      <button type="button" className="secondary" onClick={() => void window.bedrock.signOut()}>{tx('Выйти из аккаунта')}</button>
    </div>
  )
}

/** Replaces the Windows frame: drag area, app name, minimize / maximize / close. macOS keeps its own buttons. */
function TitleBar({ subtitle }: { subtitle?: string }) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    void window.bedrock.isMaximized().then(setMaximized)
    return window.bedrock.onMaximized(setMaximized)
  }, [])
  const platform = window.bedrock.platform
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

function Setup({ initial, onCancel }: { initial: Config | null; onCancel?: () => void }) {
  const [form, setForm] = useState<Config>(() => ({
    vaultPath: initial?.vaultPath ?? '',
    serverUrl: initial?.serverUrl ?? DEFAULT_SERVER,
    vaultId: initial?.vaultId ?? 'main',
    userName: initial?.userName ?? '',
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
      <h1>Bedrock</h1>
      <label>
       {tx("Папка хранилища на этом компьютере")}
        <div className="row">
          <input {...field('vaultPath')} readOnly required placeholder={tx("Не выбрана")} />
          <button type="button" onClick={pickFolder}>{tx("Выбрать…")}</button>
        </div>
      </label>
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
]

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

type Workspaces = Record<string, { panes: unknown; sides: Sides; leftOpen: boolean; rightOpen: boolean; leftTab: string; rightTab: string }>

function Workspace({ config, popout }: { config: Config; popout?: View }) {
  const vault = useMemo(() => new Vault(config), [config])
  useEffect(() => {
    void vault.start()
    return () => vault.stop()
  }, [vault])
  useSyncExternalStore(vault.subscribe, () => vault.version)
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
  const [leftOpen, setLeftOpen] = useState(() => !popout && localStorage.getItem('bedrock.left') !== '0')
  const [rightOpen, setRightOpen] = useState(() => !popout && localStorage.getItem('bedrock.right') === '1')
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
    localStorage.setItem('bedrock.left', leftOpen ? '1' : '0')
    localStorage.setItem('bedrock.right', rightOpen ? '1' : '0')
    localStorage.setItem('bedrock.leftTab', leftTab)
    localStorage.setItem('bedrock.rightTab', rightTab)
    localStorage.setItem('bedrock.sides', JSON.stringify(savedSides))
  }, [editMode, leftOpen, rightOpen, leftTab, rightTab, savedSides])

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
    void window.bedrock.openWindow(v)
  }, [])

  /** Opens a file, optionally at a line (search results, backlinks, outline). Without `inNewTab`, the click decides. */
  const openNote = useCallback((id: string, line?: number, inNewTab?: boolean) => {
    const how = takeIntent()
    if (inNewTab === undefined && how?.split) return openInSplit({ kind: 'note', id })
    const newTab = inNewTab ?? how?.newTab ?? false
    if (line !== undefined) {
      const pane = activeRef.current
      setReadingOf(pane, false)
      pendingJump.current = { pane, line }
      const editor = editorViews.current.get(pane)
      if (editor && noteIdRef.current === id && !newTab) {
        jump(editor, line)
        pendingJump.current = null
      }
    }
    if (newTab && line === undefined) setReadingOf(activeRef.current, getEditorSettings().defaultView === 'reading')
    rememberRecent('bedrock.recent.files', id) // the quick switcher lists recent files first
    setView({ kind: 'note', id }, newTab)
  }, [setView, setReadingOf, openInSplit])
  const noteIdRef = useRef(noteId)
  noteIdRef.current = noteId
  const activePathRef = useRef<string | undefined>(undefined)
  activePathRef.current = noteId ? vault.entry(noteId)?.path : undefined

  const open = useCallback((target: string) => {
    const id = vault.resolve(target, true)
    if (id) openNote(id)
  }, [vault, openNote])
  const embed = useCallback((target: string) => vault.embedSource(target), [vault])
  useMemo(() => bindPropertyTypes(vault.meta), [vault]) // the vault's shared property types
  useMemo(() => registerCodeBlock('query', (el, source) => renderQueryBlock(el, source, { vault, openNote })), [vault, openNote])
  /** A date property's day: open (or create) that daily note. */
  const openDate = useCallback(async (d: string) => {
    const date = localDate(d)
    const id = date ? await vault.dailyNote(date) : undefined
    if (id) openNote(id)
  }, [vault, openNote])
  // Set while rendering, not in an effect: notes (children) render their embeds before a parent's effects run.
  useMemo(() => setWidgetMounter((el, spec) => mountEmbed(el, spec, { vault, open, openFile: openNote })), [vault, open, openNote])
  const host = useMemo<LinkHost>(
    () => ({
      exists: (t) => !!vault.resolve(t),
      open,
      names: () => vault.linkNames(),
      embed,
      saveAttachment: (name, bytes) => vault.saveAttachment(name, bytes, activePathRef.current),
      ...vaultLinkHost(vault),
      openDate,
    }),
    [vault, open, embed, openDate],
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

  /** `folder` undefined: where the "default location for new notes" setting says. */
  const createNote = useCallback((folder?: string, kind: DocKind = 'note') => {
    const id = vault.newNote(folder, kind, activePathRef.current)
    setView({ kind: 'note', id })
    setReading(false)
    setRenaming(id)
    setLeftOpen(true)
    setLeftTab('files')
  }, [vault]) // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (id: string, path: string) => {
    if (
      !(await confirmDialog({
        title: tx('Удалить файл?'),
        message: tx("Удалить «{0}» у всех? Его можно будет восстановить из корзины (значок корзины слева) в течение 30 дней.", path),
        confirmLabel: tx('Удалить'),
        danger: true,
      }))
    ) return
    vault.remove(id)
    if (noteId === id) setView(null)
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
    { ...BUILTIN_PANELS[8], render: () => <PropertiesView vault={vault} onSearch={(q) => (setQuery(q), showPanel('search'))} /> },
    ...pluginSidePanels(),
    ...collabPanels(lazyCtx).map((p) => ({ ...p, defaultSide: p.side })),
  ]
  const PANEL_PLUGIN: Record<string, CorePluginId> = { tags: 'tags', bookmarks: 'bookmarks', trash: 'history', backlinks: 'backlinks', outgoing: 'outgoing', outline: 'outline' }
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
      setRightTab(id)
    } else {
      setLeftOpen(true)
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
    { id: 'split-right', label: tx('Разделить вправо'), run: () => void panes.split(activePane, 'row') },
    { id: 'split-down', label: tx('Разделить вниз'), run: () => void panes.split(activePane, 'column') },
    ...(panes.count > 1 ? [{ id: 'close-pane', label: tx('Закрыть панель'), run: () => panes.closePane(activePane) }] : []),
    { id: 'reopen-tab', label: tx('Открыть закрытую вкладку'), hotkey: 'Ctrl+Shift+T', run: panes.reopenClosed },
    { id: 'pin-tab', label: tabs.tabs[tabs.active]?.pinned ? tx('Открепить вкладку') : tx('Закрепить вкладку'), run: () => tabs.togglePin(tabs.active) },
    { id: 'stacked', label: tabs.stacked ? tx('Обычные вкладки') : tx('Вкладки стопкой'), run: tabs.toggleStacked },
    { id: 'workspace-save', label: tx('Раскладки: сохранить текущую…'), run: () => showModal((close) => <NameDialog title={tx("Сохранить раскладку")} placeholder={tx("Название, например «Письмо»")} onOk={(name) => (saveWorkspace(name), close())} onClose={close} />) },
    { id: 'workspace-load', label: tx('Раскладки: открыть…'), run: () => setPalette('workspace-load') },
    { id: 'workspace-delete', label: tx('Раскладки: удалить…'), run: () => setPalette('workspace-delete') },
    { id: 'random', label: tx('Открыть случайную заметку'), run: () => files.length && openNote(files[Math.floor(Math.random() * files.length)].id) },
    { id: 'daily', label: tx('Открыть заметку на сегодня'), hotkey: 'Alt+D', run: openDaily },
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
          { id: 'delete', label: tx('Удалить заметку'), run: () => remove(current.id, current.path) },
          { id: 'template', label: tx('Вставить шаблон'), hotkey: 'Alt+T', run: () => setPalette('templates') },
          { id: 'insert-date', label: tx('Вставить текущую дату'), run: () => insertText(formatDate(new Date(), vault.settings().dateFormat)) },
          { id: 'insert-time', label: tx('Вставить текущее время'), run: () => insertText(formatDate(new Date(), vault.settings().timeFormat)) },
          {
            id: 'bookmark',
            label: vault.isBookmarked({ kind: 'note', id: current.id }) ? tx('Убрать из закладок') : tx('Добавить в закладки'),
            run: () => vault.toggleBookmark({ kind: 'note', id: current.id }),
          },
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
    ...(current ? [{ id: 'slides', label: tx('Слайды: показать заметку как презентацию'), run: () => showModal((close) => <Slides text={vault.text(current.id)} embed={embed} onClose={close} />) }] : []),
    ...foldCommands(activeEditor),
    ...explorerCommands(ctx),
    ...markdownCommands(ctx),
    ...searchCommands(ctx),
    ...composerCommands(ctx),
    ...audioCommands(ctx),
  )
  // Commands of switched-off modules (Settings → Модули) disappear.
  const COMMAND_PLUGIN: Record<string, CorePluginId> = {
    graph: 'graph', local: 'graph', 'new-canvas': 'canvas', 'new-base': 'bases', daily: 'daily', template: 'templates', unique: 'unique',
    bookmarks: 'bookmarks', bookmark: 'bookmarks', backlinks: 'backlinks', outgoing: 'outgoing', outline: 'outline', tags: 'tags',
    'composer-merge': 'composer', 'composer-extract': 'composer', 'composer-settings': 'composer', 'audio-record': 'recorder',
    'web-viewer': 'webviewer', history: 'history', trash: 'history', 'settings-history': 'history', publish: 'publish', slides: 'slides',
  }
  const visible = commands.filter((c) => !COMMAND_PLUGIN[c.id] || on(COMMAND_PLUGIN[c.id]))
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
  outside.current.uri = (url) => {
    const a = parseUri(url)
    if (!a || (a.vault && a.vault !== config.vaultId)) return
    if (a.action === 'open') {
      const id = vault.resolve(a.file.replace(/\.md$/, ''))
      if (!id) return void notify(tx("В хранилище нет файла «{0}»", a.file))
      const line = a.heading ? headings(vault.text(id)).find((h) => h.text === a.heading)?.line : undefined
      openNote(id, line, false)
    } else if (a.action === 'new') {
      const id = vault.newNote(a.folder ? `${a.folder.replace(/\/*$/, '')}/` : undefined, 'note', activePathRef.current)
      if (a.content) vault.replaceText(id, a.content)
      if (a.name) vault.rename(id, `${vault.entry(id)!.path.replace(/[^/]*$/, '')}${a.name}.md`)
      openNote(id, undefined, false)
    } else if (a.action === 'search') ctx.search(a.query)
    else commandsRef.current.find((c) => c.id === a.action)?.run() // daily, unique
  }
  outside.current.web = (url) => (on('webviewer') ? setView({ kind: 'web', url }, true) : void window.open(url))
  useEffect(() => {
    const offUri = window.bedrock.onOpenUri((url) => outside.current.uri(url))
    const offWeb = window.bedrock.onOpenWebLink((url) => outside.current.web(url))
    return () => {
      offUri?.()
      offWeb?.()
    }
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
  ]

  const ACTION_PLUGIN: Record<string, CorePluginId> = { daily: 'daily', graph: 'graph', 'new-canvas': 'canvas', 'new-base': 'bases', unique: 'unique' }
  const shownActions = actions.filter((a) => !ACTION_PLUGIN[a.id] || on(ACTION_PLUGIN[a.id]))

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
              {paneReading ? (
                <Reader doc={doc} open={open} embed={embed} refreshKey={vault.version} openDate={openDate} />
              ) : (
                <Editor id={current.id} doc={doc} awareness={vault.client.awareness} mode={editMode} host={host} notesKey={notesKey + vault.version} onView={isActive ? onViewOf(pane) : undefined} commands={allCommands} readOnly={vault.client.readOnly} />
              )}
            </div>
          </div>
        )}
        {!pv && <div className="empty">{tx("Выберите заметку слева или создайте новую (Ctrl+N). Ctrl+O — быстрый переход, Ctrl+P — команды.")}</div>}
        {attachment && <AttachmentView path={attachment.path} />}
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

  const renderPane = (pane: string) => {
    const paneTabs = panes.tabsOf(pane)
    const stacked = paneTabs.stacked && paneTabs.tabs.length > 1
    return (
      <div
        key={pane}
        className={`main${panes.count > 1 && pane === activePane ? ' active-pane' : ''}`}
        onPointerDownCapture={() => panes.setActive(pane)}
        onFocusCapture={() => panes.setActive(pane)}
      >
        <TabBar
          tabs={paneTabs}
          title={(v) => tabTitle(v, vault)}
          onSplit={(dir) => void panes.split(pane, dir)}
          onClosePane={panes.count > 1 ? () => panes.closePane(pane) : undefined}
          onTransfer={(from, index, toIndex) => panes.transfer(from, index, pane, toIndex)}
          onOpenFile={(id) => paneTabs.navigate({ kind: 'note', id }, true)}
        />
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

  return (
    <div className="app" style={{ gridTemplateColumns: `${leftOpen ? '280px' : '0'} minmax(0, 1fr) ${rightOpen ? '280px' : '0'}` }}>
      <aside className="sidebar">
        <div className="sidebar-head">
          <SidebarTabs side="left" ids={sides.left} panels={panelMap} active={leftActive} onSelect={setLeftTab} onMove={movePanelTo} />
          <ActionsBar actions={shownActions} />
        </div>
        <div className="sidebar-body">{leftActive && panelMap.get(leftActive)?.render()}</div>
        <VaultPanel name={config.vaultId} status={vault.client.status} switcher={<VaultSwitcher />} onSettings={() => setVaultSettingsOpen(true)} onConnection={onConnectionSettings} />
      </aside>

      <main className="workspace">
        <LayoutView node={panes.layout} render={renderPane} resize={panes.resize} />
      </main>

      <aside className="sidebar right">
        <div className="sidebar-head">
          <SidebarTabs side="right" ids={sides.right} panels={panelMap} active={rightActive} onSelect={setRightTab} onMove={movePanelTo} />
        </div>
        <div className="sidebar-body">{rightActive && panelMap.get(rightActive)?.render()}</div>
      </aside>

      <footer className="status">
        <UpdateBanner />
        <span className={`dot ${vault.client.status}`} />
        {STATUS[vault.client.status]}
        {vault.client.readOnly && <span className="badge" title={tx("Ваш ключ даёт только просмотр: правки не отправляются")}>{tx("только чтение")}</span>}
        <span className="spacer" />
        {current && editorSettings.showModeInStatus && <span className="muted">{reading ? tx('Чтение') : editMode === 'live' ? 'Live Preview' : tx('Исходный код')}</span>}
        {noteId && vault.lastEdit(noteId) && <span className="muted" title={tx("Кто правил последним")}>{tx("Изменил(а): ")}{vault.lastEdit(noteId)!.by}, {new Date(vault.lastEdit(noteId)!.at).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}
        <RecordingIndicator ctx={ctx} />
        {current && on('wordcount') && <NoteStats vault={vault} id={current.id} onBacklinks={() => showPanel('backlinks')} />}
        <PluginStatusItems />
        <FollowIndicator ctx={ctx} />
        <Avatars peers={peers} withNames onFollow={toggleFollow} following={following} />
      </footer>

      {settingsOpen && <Appearance onClose={() => setSettingsOpen(false)} vault={vault} commands={commands} initial={settingsOpen === 'server' ? 'server' : undefined} />}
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
          onPick={(item, inNewTab) => openNote(item.id, undefined, inNewTab)}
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
  const [value, setValue] = useState(initial)
  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={(e) => (e.preventDefault(), value.trim() && onOk(value.trim()))}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <input autoFocus value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onClose()} />
        <button type="submit" disabled={!value.trim()}>{tx("Сохранить")}</button>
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

function NoteStats({ vault, id, onBacklinks }: { vault: Vault; id: string; onBacklinks: () => void }) {
  const text = vault.text(id)
  const body = text.slice(readFrontmatter(text)?.end ?? 0)
  const words = countWords(text)
  return (
    <span className="stats">
      <span className="clickable" onClick={onBacklinks}>{tx("Обратных ссылок: ")}{vault.backlinkCount(id)}</span>{tx(" · Свойств: ")}{propertyCount(text)}{tx(" · Слов:")}{' '}
      {words.toLocaleString(LOCALE)}{tx(" · Символов: ")}{countCharacters(text).toLocaleString(LOCALE)}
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
  if (view.kind === 'web') return view.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]
  const path = vault.entry(view.id)?.path ?? ''
  return view.kind === 'local' ? tx("Граф: {0}", displayName(path)) : displayName(path)
}

/** An attachment opened from the file tree: the picture, PDF, audio or video itself. */
function AttachmentView({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const media = mediaKind(path)
    if (media) host.current?.replaceChildren(mediaElement(fileUrl(path), media))
  }, [path])
  if (!mediaKind(path)) return <OtherFileView path={path} />
  return (
    <div className="pane">
      <div className="note-header">
        <span className="breadcrumb muted">{path.split('/').join(' / ')}</span>
      </div>
      <div className="attachment-view" ref={host} />
    </div>
  )
}
