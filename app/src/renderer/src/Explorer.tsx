// File explorer: folder tree with sorting, filter, multi-select, drag & drop, context menus; move dialog; file commands.
import { AppWindow, ArrowUpDown, Bookmark, Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, Columns2, Copy, EllipsisVertical, ExternalLink, File, FileCode2, FilePlus, FileText, FolderInput, FolderOpen, FolderPlus, FolderSearch, GitBranch, GitMerge, History, Image, LayoutDashboard, Link, Lock, Pencil, RefreshCw, SlidersHorizontal, Table, Trash2, X } from 'lucide'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AppCtx, Command } from './appContext'
import { lineBookmark } from './bookmarkModel'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { type MenuItem, showContextMenu } from './ContextMenu'
import { ancestors, baseName, buildTree, type FileRef, flattenTree, type FlatTreeRow, folderOf, outermost, pathFilter, rangeKeys, type SortMode, type Stats, visibleSlice } from './fileOps'
import { ensureGithubTree, getTreeState, githubConfig, githubVersion, openUnityPreview, subscribeGithub } from './githubClient'
import { unityImageMime } from '../../../../shared/github.ts'
import { Icon } from './Icon'
import { displayName } from './links'
import { isLongPressSuppressed, isNonDesktop, longPressHandlers, useIsMobile } from './mobile'
import { pickMergeTarget } from './NoteComposer'
import { Palette } from './Palette'
import { type NoteTitleSource, onRenderChange, renderSettings } from './renderSettings'
import { WranglerModal, type WranglerInitial } from './WranglerModal'
import { docKind, mediaKind, type Peer, type Vault } from './vault'
import './explorer.css'
import { LOCALE, tx } from './i18n.ts'

/** One file id: editors, canvases and tab bars take it. */
export const DRAG = 'application/x-bedrock-note'
/** JSON list of dragged explorer items: file ids and folder paths ('A/'). */
export const DRAG_ITEMS = 'application/x-bedrock-items'

const api = window.bedrock
const collapsedKey = 'bedrock.collapsed'
const sortKey = 'bedrock.explorerSort'
const SORTS: [SortMode, string][] = [
  ['name-asc', tx('По имени (А → Я)')],
  ['name-desc', tx('По имени (Я → А)')],
  ['mtime-new', tx('По изменению (новые сверху)')],
  ['mtime-old', tx('По изменению (старые сверху)')],
  ['ctime-new', tx('По созданию (новые сверху)')],
  ['ctime-old', tx('По созданию (старые сверху)')],
]
const isFolder = (key: string) => key.endsWith('/')
const when = (at: number) => new Date(at).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Explorer items being dragged (from the tree), or null. */
export function draggedKeys(e: React.DragEvent): string[] | null {
  try {
    const many = e.dataTransfer.getData(DRAG_ITEMS)
    if (many) return JSON.parse(many)
  } catch {
    return null
  }
  const one = e.dataTransfer.getData(DRAG)
  return one ? [one] : null
}
const dragsItems = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAG_ITEMS) || e.dataTransfer.types.includes(DRAG)

const pathOfKey = (vault: Vault, key: string) => (isFolder(key) ? key : (vault.entry(key)?.path ?? ''))

/** Moves files (ids) and folders ('A/') into `folder` ('' or 'B/'); alerts what could not move. */
export function moveKeys(vault: Vault, keys: string[], folder: string) {
  const errors = new Set<string>()
  for (const key of outermost(keys, (k) => pathOfKey(vault, k))) {
    const problem = isFolder(key) ? vault.moveFolder(key, folder) : vault.moveFile(key, folder)
    if (problem) errors.add(problem)
  }
  if (errors.size) notify([...errors].join('\n'))
}

/** Offers to delete the attachments that only the deleted notes used (they go to the trash too). */
export async function removeOrphans(vault: Vault, ids: string[]) {
  if (!ids.length) return
  const names = ids.map((i) => vault.entry(i)?.path ?? '').filter(Boolean)
  const ok = await confirmDialog({
    title: tx('Удалить и вложения?'),
    message: tx("Эти вложения больше нигде не используются: {0}. Удалить их тоже? Их можно восстановить из корзины.", names.slice(0, 6).join(', ') + (names.length > 6 ? '…' : '')),
    confirmLabel: tx('Удалить вложения'),
    cancelLabel: tx('Оставить'),
    danger: true,
  })
  if (ok) vault.meta.transact(() => ids.forEach((i) => vault.remove(i)))
}

/** Deletes files and folders for everyone (to the shared trash) after one confirmation. */
async function deleteKeys(vault: Vault, keys: string[]): Promise<boolean> {
  const top = outermost(keys, (k) => pathOfKey(vault, k))
  const count = vault.allFiles().filter((f) => top.some((k) => (isFolder(k) ? f.path.startsWith(k) : f.id === k))).length
  if (
    !(await confirmDialog({
      title: tx('Удалить выбранное?'),
      message: tx("Удалить у всех выбранное ({0}), файлов: {1}? Их можно будет восстановить из корзины в течение 30 дней.", top.length, count),
      confirmLabel: tx('Удалить'),
      danger: true,
    }))
  ) return false
  const notes = vault.allFiles().filter((f) => !f.hash && top.some((k) => (isFolder(k) ? f.path.startsWith(k) : f.id === k))).map((f) => f.id)
  const orphans = vault.orphanAttachments(notes).filter((o) => !top.some((k) => (isFolder(k) ? vault.entry(o)?.path.startsWith(k) : o === k)))
  vault.meta.transact(() => {
    for (const k of top) isFolder(k) ? vault.deleteFolder(k) : vault.remove(k)
  })
  await removeOrphans(vault, orphans)
  return true
}

async function deleteFolderAsk(vault: Vault, folder: string) {
  const count = vault.allFiles().filter((f) => f.path.startsWith(folder)).length
  const what = count ? tx(" Файлов в ней: {0} — их можно будет восстановить из корзины в течение 30 дней.", count) : ''
  if (
    await confirmDialog({
      title: tx('Удалить папку?'),
      message: tx("Удалить папку «{0}» у всех?{1}", folder.slice(0, -1), what),
      confirmLabel: tx('Удалить'),
      danger: true,
    })
  ) vault.deleteFolder(folder)
}

/** A free "Без названия" folder name inside `parent`. */
function newFolderPath(vault: Vault, parent: string): string {
  const taken = vault.folderPaths()
  let path = tx("{0}Без названия/", parent)
  for (let i = 1; taken.has(path); i++) path = tx("{0}Без названия {1}/", parent, i)
  return path
}

// Reveal requests (bookmarks, commands) reach the explorer even when it mounts afterwards.
type Reveal = { key: string; rename?: boolean }
let pendingReveal: Reveal | null = null
const reveals = new EventTarget()
/** Shows a file (id) or folder ('A/') in the explorer: opens its folders, selects it and scrolls to it. */
export function revealInExplorer(key: string, rename = false) {
  pendingReveal = { key, rename }
  reveals.dispatchEvent(new Event('reveal'))
}

/** Folder picker for "Переместить в…". */
export function MoveDialog({ vault, keys, onClose }: { vault: Vault; keys: string[]; onClose: () => void }) {
  const moving = keys.filter(isFolder)
  const folders = ['', ...[...vault.folderPaths()].sort((a, b) => a.localeCompare(b))].filter((f) => !moving.some((m) => f.startsWith(m)))
  const what = keys.length === 1 ? `«${baseName(pathOfKey(vault, keys[0]))}»` : tx("{0} элем.", keys.length)
  return (
    <Palette
      placeholder={tx("Переместить {0} в папку…", what)}
      items={folders.map((f) => ({ id: f || '/', label: f ? f.slice(0, -1) : tx('/ (корень хранилища)') }))}
      onPick={(item) => moveKeys(vault, keys, item.id === '/' ? '' : item.id)}
      onClose={onClose}
    />
  )
}

/** A file Bedrock doesn't show (with "Show all file types"): open it in another program. */
export function OtherFileView({ path }: { path: string }) {
  const nonDesktop = isNonDesktop()
  return (
    <div className="other-file">
      <Icon icon={File} size={40} />
      <div className="other-file-name">{baseName(path)}</div>
      <div className="muted">{tx("Bedrock не показывает файлы этого типа")}</div>
      {!nonDesktop && (
        <div className="other-file-actions">
          <button onClick={() => void api.openExternal(path).catch((e: unknown) => notify(String(e)))}><Icon icon={ExternalLink} />{tx(" Открыть в программе по умолчанию")}</button>
          <button onClick={() => void api.reveal(path)}><Icon icon={FolderOpen} />{tx(" Показать в проводнике")}</button>
        </div>
      )}
    </div>
  )
}

type TreeProps = {
  vault: Vault
  activeId: string | null
  peers: Peer[]
  onOpen: (id: string, line?: number, inNewTab?: boolean) => void
  onNewNote: (folder: string) => void
  renaming: string | null
  setRenaming: (id: string | null) => void
  onDelete: (id: string, path: string) => void
  /** Needed for: open to the right / in a new window, search in folder, new canvas / base. */
  ctx?: AppCtx
  /** "История версий" in the file menu. */
  onHistory?: (id: string) => void
}

type Tree = TreeProps & {
  mobile: boolean
  titleMode: NoteTitleSource
  isOpen: (path: string) => boolean
  toggle: (path: string) => void
  selected: Set<string>
  click: (e: React.MouseEvent, key: string) => boolean
  menu: (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, key: string) => void
  dragStart: (e: React.DragEvent, key: string) => void
  dropOn: (e: React.DragEvent, folder: string) => void
  renamingFolder: string | null
  setRenamingFolder: (path: string | null) => void
}

const VIRTUALIZE_OVER = 120

/** Folders and files; drag onto a folder to move (links are updated), right-click / long-press for actions, Alt/Shift-click to select. */
export function FileTree(props: TreeProps) {
  const { vault, ctx } = props
  const mobile = useIsMobile()
  const nonDesktop = isNonDesktop()
  // On mobile, folders start collapsed by default when the user hasn't saved a collapse preference yet (keeps large vaults light).
  const [defaultCollapsed, setDefaultCollapsed] = useState(() => mobile && localStorage.getItem(collapsedKey) === null)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [collapsed, setCollapsedState] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(collapsedKey) ?? '[]')))
  const [sort, setSortState] = useState<SortMode>(() => (localStorage.getItem(sortKey) as SortMode | null) ?? 'name-asc')
  const [filter, setFilter] = useState('')
  const [stats, setStats] = useState<Stats>({})
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const [moving, setMoving] = useState<string[] | null>(null)
  const [wrangler, setWrangler] = useState<WranglerInitial | null>(null)
  const [titleMode, setTitleMode] = useState<NoteTitleSource>(() => renderSettings().noteTitleSource)
  useEffect(() => onRenderChange(() => setTitleMode(renderSettings().noteTitleSource)), [])
  const [scroll, setScroll] = useState({ top: 0, height: 600 })
  const list = useRef<HTMLUListElement>(null)

  const setCollapsed = (next: Set<string>) => {
    setDefaultCollapsed(false)
    setCollapsedState(next)
    localStorage.setItem(collapsedKey, JSON.stringify([...next]))
  }
  const setSort = (next: SortMode) => {
    setSortState(next)
    localStorage.setItem(sortKey, next)
  }

  const match = pathFilter(filter)
  const files = vault.allFiles().filter((f) => vault.isShown(f.path) && (!match || match(f.path)))
  const root = buildTree(files, [...vault.folders.keys()].filter((f) => !match || match(f)))
  const isOpen = (path: string) => !!match || (defaultCollapsed ? expanded.has(path) : !collapsed.has(path))
  const allPaths = [...vault.folderPaths()]
  const anyOpen = allPaths.some((p) => (defaultCollapsed ? expanded.has(p) : !collapsed.has(p)))
  const rows = useMemo(() => flattenTree(root, isOpen, sort, stats), [root, defaultCollapsed, expanded, collapsed, sort, stats, filter]) // eslint-disable-line react-hooks/exhaustive-deps
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const rowHeight = mobile ? 44 : 29
  const virtualized = rows.length > VIRTUALIZE_OVER

  useEffect(() => {
    const host = list.current?.closest<HTMLElement>('.sidebar-body')
    if (!host) return
    const sync = () => setScroll({ top: host.scrollTop, height: host.clientHeight || 600 })
    sync()
    host.addEventListener('scroll', sync, { passive: true })
    const ro = new ResizeObserver(sync)
    ro.observe(host)
    return () => {
      host.removeEventListener('scroll', sync)
      ro.disconnect()
    }
  }, [])

  // Times for sorting by modified / created, re-read a moment after changes.
  useEffect(() => {
    if (sort.startsWith('name')) return
    const t = setTimeout(() => void api.stats().then(setStats), 1500)
    return () => clearTimeout(t)
  }, [sort, vault.version])

  const reveal = ({ key, rename }: Reveal, select: boolean) => {
    const path = pathOfKey(vault, key)
    if (!path) return
    const hidden = ancestors(path).filter((a) => !isOpen(a))
    if (hidden.length) {
      if (defaultCollapsed) setExpanded((prev) => new Set([...prev, ...hidden]))
      else setCollapsed(new Set([...collapsed].filter((c) => !hidden.includes(c))))
    }
    if (select) setSelected(new Set([key]))
    if (rename && isFolder(key)) setRenamingFolder(key)
    requestAnimationFrame(() => {
      const el = list.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)
      if (el) return el.scrollIntoView({ block: 'nearest' })
      const idx = rowsRef.current.findIndex((r) => r.key === key)
      const host = list.current?.closest<HTMLElement>('.sidebar-body')
      if (idx >= 0 && host) host.scrollTop = Math.max(0, idx * rowHeight - host.clientHeight / 3)
    })
  }
  const revealRef = useRef(reveal)
  revealRef.current = reveal

  useEffect(() => {
    if (props.activeId) revealRef.current({ key: props.activeId }, false)
  }, [props.activeId])

  useEffect(() => {
    const take = () => {
      if (!pendingReveal) return
      revealRef.current(pendingReveal, true)
      pendingReveal = null
    }
    take()
    reveals.addEventListener('reveal', take)
    return () => reveals.removeEventListener('reveal', take)
  }, [])

  const toggle = (path: string) => {
    if (defaultCollapsed) {
      setExpanded((prev) => {
        const next = new Set(prev)
        if (!next.delete(path)) next.add(path)
        return next
      })
      return
    }
    const next = new Set(collapsed)
    if (!next.delete(path)) next.add(path)
    setCollapsed(next)
  }

  /** Alt-click toggles, Shift-click selects a range; true when the click only changed the selection. */
  const click = (e: React.MouseEvent, key: string) => {
    if (isLongPressSuppressed()) return true
    if (e.shiftKey && anchor) {
      setSelected(new Set(rangeKeys(rows.map((r) => r.key), anchor, key)))
      return true
    }
    setAnchor(key)
    if (e.altKey) {
      const next = new Set(selected)
      if (!next.delete(key)) next.add(key)
      setSelected(next)
      return true
    }
    if (selected.size) setSelected(new Set())
    return false
  }

  const newFolder = (parent: string) => {
    const path = newFolderPath(vault, parent)
    const problem = vault.createFolder(path)
    if (problem) return void notify(problem)
    if (parent && !isOpen(parent)) toggle(parent)
    setRenamingFolder(path)
  }

  const createIn = (folder: string): MenuItem[] => [
    { label: tx('Новая заметка'), icon: FilePlus, run: () => props.onNewNote(folder) },
    ...(ctx
      ? [
          { label: tx('Новый холст'), icon: LayoutDashboard, run: () => ctx.createFile(folder, 'canvas') },
          { label: tx('Новая база'), icon: Table, run: () => ctx.createFile(folder, 'base') },
        ]
      : []),
    { label: tx('Новая папка'), icon: FolderPlus, run: () => newFolder(folder) },
  ]

  const bookmarkItem = (b: Parameters<Vault['toggleBookmark']>[0]): MenuItem => ({
    label: vault.isBookmarked(b) ? tx('Убрать из закладок') : tx('В закладки'),
    icon: Bookmark,
    run: () => vault.toggleBookmark(b),
  })

  const fileMenu = (id: string, path: string): MenuItem[] => {
    const view = { kind: 'note' as const, id }
    return [
      { label: tx('Открыть в новой вкладке'), icon: FilePlus, run: () => props.onOpen(id, undefined, true) },
      ...(ctx && !mobile ? [{ label: tx('Открыть справа'), icon: Columns2, run: () => ctx.openInSplit(view, 'row') }] : []),
      ...(ctx && !nonDesktop ? [{ label: tx('Открыть в новом окне'), icon: AppWindow, run: () => ctx.openInWindow(view) }] : []),
      { separator: true },
      { label: tx('Дублировать'), icon: Copy, run: () => void vault.duplicate(id).then((copy) => copy && props.onOpen(copy)) },
      { label: tx('Переместить в…'), icon: FolderInput, run: () => setMoving([id]) },
      bookmarkItem({ kind: 'file', id }),
      ...(ctx && docKind(path) === 'note' ? [{ label: tx('Объединить с другой заметкой…'), icon: GitMerge, run: () => pickMergeTarget(ctx, [id]) }] : []),
      { label: tx('Копировать путь'), icon: Link, run: () => void navigator.clipboard.writeText(path) },
      ...(docKind(path) && props.onHistory ? [{ label: tx('История версий'), icon: History, run: () => props.onHistory!(id) }] : []),
      ...(!nonDesktop
        ? [
            { separator: true as const },
            { label: tx('Показать в проводнике'), icon: FolderOpen, run: () => void api.reveal(path) },
            { label: tx('Открыть в программе по умолчанию'), icon: ExternalLink, run: () => void api.openExternal(path).catch((e: unknown) => notify(String(e))) },
          ]
        : []),
      { separator: true },
      { label: tx('Переименовать'), icon: Pencil, hotkey: mobile ? undefined : tx('Двойной щелчок'), run: () => props.setRenaming(id) },
      { label: tx('Удалить'), icon: Trash2, danger: true, run: () => props.onDelete(id, path) },
    ]
  }

  const folderMenu = (path: string): MenuItem[] => {
    const fn = vault.folderNote(path)
    return [
      ...createIn(path),
      fn
        ? { label: tx('Открыть заметку папки'), icon: FileText, run: () => props.onOpen(fn.id) }
        : {
            label: tx('Создать заметку папки'),
            icon: FilePlus,
            run: () => {
              const name = baseName(path)
              const res = vault.createAt(`${path}${name}.md`, `# ${name}\n`)
              if ('id' in res) props.onOpen(res.id)
              else notify(res.error)
            },
          },
      { separator: true },
      ...(ctx ? [{ label: tx('Искать в папке'), icon: FolderSearch, run: () => ctx.search(`path:"${path}"`) }] : []),
      { label: tx('Теги и свойства…'), icon: SlidersHorizontal, run: () => setWrangler({ action: 'add-tag', folder: path.replace(/\/$/, '') }) },
      { label: tx('Переместить в…'), icon: FolderInput, run: () => setMoving([path]) },
      bookmarkItem({ kind: 'folder', path }),
      { separator: true },
      { label: tx('Переименовать'), icon: Pencil, run: () => setRenamingFolder(path) },
      { label: tx('Удалить'), icon: Trash2, danger: true, run: () => void deleteFolderAsk(vault, path) },
    ]
  }

  const menu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, key: string) => {
    e.stopPropagation?.()
    if (selected.size > 1 && selected.has(key)) {
      const keys = [...selected]
      const noteIds = keys.filter((k) => !isFolder(k) && docKind(vault.entry(k)?.path ?? '') === 'note')
      return showContextMenu(e, [
        { label: tx("Переместить в… ({0})", keys.length), icon: FolderInput, run: () => setMoving(keys) },
        ...(noteIds.length > 0
          ? [{ label: tx('Теги и свойства… ({0})', noteIds.length), icon: SlidersHorizontal, run: () => setWrangler({ action: 'add-tag', noteIds }) }]
          : []),
        ...(ctx && noteIds.length > 1
          ? [{ label: tx("Объединить заметки… ({0})", noteIds.length), icon: GitMerge, run: () => pickMergeTarget(ctx, noteIds) }]
          : []),
        { label: tx('В закладки'), icon: Bookmark, run: () => keys.forEach((k) => vault.addBookmark(isFolder(k) ? { kind: 'folder', path: k } : { kind: 'file', id: k })) },
        { separator: true },
        { label: tx("Удалить ({0})", keys.length), icon: Trash2, danger: true, run: () => void deleteKeys(vault, keys).then((ok) => ok && setSelected(new Set())) },
      ])
    }
    if (!selected.has(key) && selected.size) setSelected(new Set())
    if (isFolder(key)) return showContextMenu(e, folderMenu(key))
    const path = vault.entry(key)?.path
    if (path) showContextMenu(e, fileMenu(key, path))
  }

  const dragStart = (e: React.DragEvent, key: string) => {
    const keys = selected.has(key) ? [...selected] : [key]
    e.dataTransfer.setData(DRAG_ITEMS, JSON.stringify(keys))
    if (!isFolder(key)) e.dataTransfer.setData(DRAG, key)
  }

  const dropOn = (e: React.DragEvent, folder: string) => {
    const keys = draggedKeys(e)
    if (!keys) return
    e.preventDefault()
    e.stopPropagation()
    moveKeys(vault, keys, folder)
    setSelected(new Set())
  }

  const tree: Tree = { ...props, mobile, titleMode, isOpen, toggle, selected, click, menu, dragStart, dropOn, renamingFolder, setRenamingFolder }
  const slice = virtualized ? visibleSlice(rows.length, rowHeight, scroll.top, scroll.height) : { start: 0, end: rows.length, topPad: 0, bottomPad: 0 }
  const shownRows = rows.slice(slice.start, slice.end)

  return (
    <div className="explorer">
      <div className="explorer-bar">
        <input
          className="explorer-filter"
          placeholder={tx("Фильтр по пути, -исключить")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
        />
        <button className="icon-btn" title={tx("Новая папка")} aria-label={tx("Новая папка")} onClick={() => newFolder('')}><Icon icon={FolderPlus} size={15} /></button>
        <button
          className="icon-btn"
          title={tx("Сортировка")}
          aria-label={tx("Сортировка")}
          onClick={(e) => showContextMenu(e, SORTS.map(([mode, label]) => ({ label, icon: mode === sort ? Check : undefined, run: () => setSort(mode) })))}
        >
          <Icon icon={ArrowUpDown} size={15} />
        </button>
        <button
          className="icon-btn"
          title={anyOpen ? tx('Свернуть все папки') : tx('Развернуть все папки')}
          aria-label={anyOpen ? tx('Свернуть все папки') : tx('Развернуть все папки')}
          onClick={() => {
            if (anyOpen) {
              setExpanded(new Set())
              setCollapsed(new Set(allPaths))
            } else {
              setCollapsed(new Set())
            }
          }}
        >
          <Icon icon={anyOpen ? ChevronsDownUp : ChevronsUpDown} size={15} />
        </button>
      </div>
      <ul
        className="files"
        ref={list}
        onDragOver={(e) => dragsItems(e) && e.preventDefault()}
        onDrop={(e) => dropOn(e, '')}
        onContextMenu={(e) => showContextMenu(e, createIn(''))}
        onClick={(e) => e.target === e.currentTarget && setSelected(new Set())}
      >
        {slice.topPad > 0 && <li aria-hidden="true" style={{ height: slice.topPad }} />}
        {shownRows.map((r) => (
          <TreeRow key={r.key} t={tree} row={r} />
        ))}
        {slice.bottomPad > 0 && <li aria-hidden="true" style={{ height: slice.bottomPad }} />}
        {match && !files.length && <li className="muted explorer-empty">{tx("Ничего не найдено")}</li>}
      </ul>
      <GithubTreeSection vault={vault} filter={filter} />
      {moving && <MoveDialog vault={vault} keys={moving} onClose={() => (setMoving(null), setSelected(new Set()))} />}
      {wrangler && <WranglerModal vault={vault} initial={wrangler} onClose={() => setWrangler(null)} />}
    </div>
  )
}

const GH_SECTION_OPEN_KEY = 'bedrock.gh.explorerOpen'
const MAX_GH_TREE_ROWS = 300

/** Collapsible read-only GitHub repository file tree pinned at the bottom of the explorer (0 Yjs / DB writes). */
function GithubTreeSection({ vault, filter }: { vault: Vault; filter: string }) {
  useSyncExternalStore(vault.subscribe, () => vault.version)
  const ghVer = useSyncExternalStore(subscribeGithub, githubVersion)
  const cfg = githubConfig(vault)
  const tree = getTreeState(cfg)
  const [open, setOpen] = useState(() => localStorage.getItem(GH_SECTION_OPEN_KEY) !== '0')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    if (cfg && !tree) void ensureGithubTree(false, cfg)
  }, [cfg?.repo, cfg?.branch]) // eslint-disable-line react-hooks/exhaustive-deps

  const match = useMemo(() => pathFilter(filter), [filter])
  const rows = useMemo(() => {
    const entries = tree?.entries ?? []
    if (!entries.length) return []
    const refs: FileRef[] = entries.filter((e) => !match || match(e.path)).map((e) => ({ id: e.path, path: e.path }))
    const root = buildTree(refs, [])
    return flattenTree(root, (p) => !!match || expanded.has(p), 'name-asc', {})
  }, [tree?.sha, tree?.entries.length, ghVer, expanded, match]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!cfg) return null

  const toggleOpen = () => {
    const next = !open
    setOpen(next)
    localStorage.setItem(GH_SECTION_OPEN_KEY, next ? '1' : '0')
  }
  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const totalFiles = tree?.entries.length ?? 0
  const dotClass = tree?.loading ? 'connecting' : !tree?.error && totalFiles > 0 ? 'online' : ''

  return (
    <div className="gh-tree-section">
      <div
        className="gh-tree-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        title={`${cfg.repo}@${cfg.branch}${tree?.sha ? ` · ${tree.sha.slice(0, 7)}` : ''}`}
        onClick={toggleOpen}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggleOpen())}
      >
        <span className={`chevron${open ? ' open' : ''}`}><Icon icon={ChevronRight} size={13} /></span>
        <span className={`dot ${dotClass}`} aria-hidden="true" />
        <Icon icon={GitBranch} size={13} />
        <span className="gh-tree-repo">{cfg.repo}</span>
        {totalFiles > 0 && <span className="gh-tree-count">{totalFiles}</span>}
        <span className="gh-tree-lock" title={tx('Только чтение (GitHub)')}><Icon icon={Lock} size={11} /></span>
        <button
          type="button"
          className="icon-btn gh-tree-refresh"
          title={tx('Обновить дерево GitHub')}
          aria-label={tx('Обновить дерево GitHub')}
          disabled={!!tree?.loading}
          onClick={(e) => (e.stopPropagation(), void ensureGithubTree(true, cfg))}
        >
          <Icon icon={RefreshCw} size={12} />
        </button>
      </div>

      {open && (
        <div className="gh-tree-body">
          {tree?.loading && !totalFiles && <div className="muted gh-tree-msg">{tx('Загрузка дерева GitHub…')}</div>}
          {tree?.error && <div className="error gh-tree-msg">{tree.error}</div>}
          {!tree?.loading && !tree?.error && totalFiles === 0 && (
            <div className="muted gh-tree-msg">{tx('В ветке нет файлов для показа')}</div>
          )}
          {totalFiles > 0 && (
            <ul className="files gh-tree-list">
              {rows.slice(0, MAX_GH_TREE_ROWS).map((r) => {
                const pad = { paddingLeft: 8 + r.depth * 14 }
                if (r.kind === 'folder') {
                  const isExp = !!match || expanded.has(r.folder.path)
                  return (
                    <li key={`gh-f:${r.folder.path}`}>
                      <div
                        className="tree-row folder gh-tree-row"
                        style={pad}
                        title={r.folder.path.slice(0, -1)}
                        onClick={() => toggleFolder(r.folder.path)}
                      >
                        <span className={`chevron${isExp ? ' open' : ''}`}><Icon icon={ChevronRight} size={14} /></span>
                        <span className="name">{r.folder.name}</span>
                      </div>
                    </li>
                  )
                }
                return (
                  <li key={`gh:${r.file.path}`}>
                    <div
                      className="tree-row gh-tree-row is-readonly"
                      style={pad}
                      data-gh-path={r.file.path}
                      title={`${r.file.path} · ${tx('Только чтение (GitHub)')}`}
                      onClick={() => openUnityPreview(r.file.path)}
                    >
                      <span className="file-icon"><Icon icon={unityImageMime(r.file.path) ? Image : FileCode2} size={13} /></span>
                      <span className="name">{baseName(r.file.path)}</span>
                    </div>
                  </li>
                )
              })}
              {rows.length > MAX_GH_TREE_ROWS && (
                <li className="muted gh-tree-msg">{tx('Показаны первые {0} — уточните фильтр', MAX_GH_TREE_ROWS)}</li>
              )}
              {match && totalFiles > 0 && rows.length === 0 && (
                <li className="muted gh-tree-msg">{tx('Нет совпадений в GitHub')}</li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function TreeRow({ t, row }: { t: Tree; row: FlatTreeRow }) {
  const pad = { paddingLeft: 8 + row.depth * 14 }
  if (row.kind === 'folder') {
    const f = row.folder
    const folderNote = t.vault.folderNote(f.path)
    const lp = longPressHandlers((pos) => t.menu(pos, f.path))
    return (
      <li className="folder-wrap">
        <div
          className={`tree-row folder${folderNote ? ' has-folder-note' : ''}${folderNote && folderNote.id === t.activeId ? ' active' : ''}${t.selected.has(f.path) ? ' selected' : ''}`}
          style={pad}
          data-key={f.path}
          draggable={!t.mobile && t.renamingFolder !== f.path}
          onDragStart={(e) => t.dragStart(e, f.path)}
          onClick={(e) => t.click(e, f.path) || (folderNote ? t.onOpen(folderNote.id, undefined, e.ctrlKey || e.metaKey || undefined) : t.toggle(f.path))}
          onDoubleClick={() => !t.mobile && t.setRenamingFolder(f.path)}
          onContextMenu={(e) => t.menu(e, f.path)}
          onDragOver={(e) => dragsItems(e) && (e.preventDefault(), e.currentTarget.classList.add('drop'))}
          onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
          onDrop={(e) => (e.currentTarget.classList.remove('drop'), t.dropOn(e, f.path))}
          {...lp}
        >
          <span className={`chevron${t.isOpen(f.path) ? ' open' : ''}`} onClick={(e) => (e.stopPropagation(), t.toggle(f.path))}><Icon icon={ChevronRight} size={14} /></span>
          {t.renamingFolder === f.path ? (
            <InlineInput
              value={f.name}
              onDone={(name) => {
                t.setRenamingFolder(null)
                if (name === null || name === f.name) return
                const problem = t.vault.renameFolder(f.path, folderOf(f.path.slice(0, -1)) + name)
                if (problem) notify(problem)
              }}
            />
          ) : (
            <span className="name" title={folderNote ? tx('{0} (заметка папки)', folderNote.path) : f.path.slice(0, -1)}>{f.name}</span>
          )}
          {t.mobile ? (
            <button className="row-action row-menu-btn" title={tx('Действия')} aria-label={tx('Действия')} onClick={(e) => (e.stopPropagation(), t.menu(e, f.path))}>
              <Icon icon={EllipsisVertical} size={16} />
            </button>
          ) : (
            <button className="row-action" title={tx("Новая заметка в папке")} aria-label={tx("Новая заметка в папке")} onClick={(e) => (e.stopPropagation(), t.onNewNote(f.path))}><Icon icon={FilePlus} size={14} /></button>
          )}
        </div>
      </li>
    )
  }
  return <FileRow t={t} f={row.file} folder={row.folder} pad={pad} />
}

function FileRow({ t, f, folder, pad }: { t: Tree; f: FileRef; folder: string; pad: { paddingLeft: number } }) {
  const edit = t.vault.lastEdit(f.id)
  const other = !docKind(f.path) && !mediaKind(f.path)
  const lp = longPressHandlers((pos) => t.menu(pos, f.id))
  return (
    <li>
      <div
        className={`tree-row${f.id === t.activeId ? ' active' : ''}${t.selected.has(f.id) ? ' selected' : ''}`}
        style={pad}
        data-key={f.id}
        data-target={mediaKind(f.path) === 'image' ? f.path : undefined} // hover shows the picture (HoverPreview)
        title={edit ? tx("{0}\nИзменил(а): {1}, {2}", f.path, edit.by, when(edit.at)) : f.path}
        draggable={!t.mobile && t.renaming !== f.id}
        onDragStart={(e) => t.dragStart(e, f.id)}
        onDragOver={(e) => dragsItems(e) && e.preventDefault()}
        onDrop={(e) => t.dropOn(e, folder)}
        onClick={(e) => t.click(e, f.id) || t.onOpen(f.id, undefined, e.ctrlKey || e.metaKey || undefined)}
        onAuxClick={(e) => e.button === 1 && t.onOpen(f.id, undefined, true)}
        onDoubleClick={() => !t.mobile && t.setRenaming(f.id)}
        onContextMenu={(e) => t.menu(e, f.id)}
        {...lp}
      >
        {other && <span className="file-icon"><Icon icon={File} size={14} /></span>}
        {t.renaming === f.id ? (
          <InlineInput
            value={displayName(f.path)}
            onDone={(name) => {
              if (name !== null) {
                const problem = t.vault.rename(f.id, `${folder}${name}`) // the vault keeps .md or the attachment's extension
                if (problem) return void notify(problem)
              }
              t.setRenaming(null)
            }}
          />
        ) : (
          <span className="name">{t.vault.noteTitle(f.id, t.titleMode)}</span>
        )}
        <Avatars peers={t.peers.filter((peer) => peer.doc === f.id)} />
        {t.mobile ? (
          <button className="row-action row-menu-btn" title={tx('Действия')} aria-label={tx('Действия')} onClick={(e) => (e.stopPropagation(), t.menu(e, f.id))}>
            <Icon icon={EllipsisVertical} size={16} />
          </button>
        ) : (
          <button className="row-action" title={tx("Удалить")} aria-label={tx("Удалить")} onClick={(e) => (e.stopPropagation(), t.onDelete(f.id, f.path))}><Icon icon={X} size={14} /></button>
        )}
      </div>
    </li>
  )
}

export function InlineInput({ value, onDone }: { value: string; onDone: (value: string | null) => void }) {
  const [text, setText] = useState(value)
  return (
    <input
      className="rename"
      autoFocus
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setText(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => onDone(text.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(text.trim() || null)
        if (e.key === 'Escape') onDone(null)
      }}
    />
  )
}

/** Renders a Google profile photo when available, falling back smoothly to the colored initial. */
export function AvatarImg({ name, color, picture, className = 'avatar' }: { name: string; color: string; picture?: string; className?: string }) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [picture])
  const showPic = !!picture && !broken
  return (
    <span
      className={`${className}${showPic ? ' has-pic' : ''}`}
      style={showPic ? { borderColor: color } : { background: color }}
      aria-hidden="true"
    >
      {showPic ? (
        <img className="avatar-img" src={picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </span>
  )
}

/** Colleagues online; with `onFollow`, a click on one follows them (their file and cursor). */
export function Avatars({ peers, withNames, onFollow, following }: { peers: Peer[]; withNames?: boolean; onFollow?: (clientId: number) => void; following?: number | null }) {
  return (
    <span className="avatars">
      {peers.map((p) => (
        <span
          key={p.clientId}
          className={`avatar${withNames ? ' with-name' : ''}${p.picture && !withNames ? ' has-pic' : ''}${onFollow ? ' clickable' : ''}${following === p.clientId ? ' following' : ''}`}
          title={onFollow ? tx("{0} — щёлкните, чтобы следить", p.name) : p.name}
          style={withNames ? { background: p.color } : p.picture ? { borderColor: p.color } : { background: p.color }}
          onClick={onFollow ? () => onFollow(p.clientId) : undefined}
        >
          {withNames ? (
            <>
              {p.picture && <AvatarImg name={p.name} color={p.color} picture={p.picture} className="avatar-mini" />}
              <span>{p.name}</span>
            </>
          ) : (
            <AvatarImg name={p.name} color={p.color} picture={p.picture} className="avatar-inner" />
          )}
        </span>
      ))}
    </span>
  )
}

/** Palette commands for files and folders (they act on the active file where they need one). */
export function explorerCommands(ctx: AppCtx): Command[] {
  const { vault } = ctx
  const file = ctx.activeFile
  const commands: Command[] = [
    {
      id: 'new-folder',
      label: tx('Создать папку'),
      run: () => {
        const path = newFolderPath(vault, '')
        const problem = vault.createFolder(path)
        if (problem) return void notify(problem)
        ctx.showLeft('files')
        revealInExplorer(path, true)
      },
    },
    { id: 'rebuild-cache', label: tx('Перестроить кэш хранилища (перечитать файлы с диска)'), run: () => void vault.rebuild().then(() => notify(tx('Кэш хранилища перестроен: файлы перечитаны с диска'), 'info')) },
    { id: 'bookmark-graph', label: tx('Добавить граф в закладки'), run: () => vault.addBookmark({ kind: 'graph' }) },
  ]
  if (!file) return commands
  return [
    ...commands,
    { id: 'move-file', label: tx('Переместить файл в…'), run: () => ctx.showModal((close) => <MoveDialog vault={vault} keys={[file.id]} onClose={close} />) },
    { id: 'duplicate-file', label: tx('Дублировать файл'), run: () => void vault.duplicate(file.id).then((copy) => copy && ctx.openNote(copy)) },
    {
      id: 'reveal-file',
      label: tx('Показать текущий файл в дереве'),
      run: () => {
        ctx.showLeft('files')
        revealInExplorer(file.id)
      },
    },
    { id: 'copy-path', label: tx('Копировать путь к файлу'), run: () => void navigator.clipboard.writeText(file.path) },
    { id: 'show-in-system', label: tx('Показать файл в проводнике'), run: () => void api.reveal(file.path) },
    { id: 'open-default-app', label: tx('Открыть в программе по умолчанию'), run: () => void api.openExternal(file.path).catch((e: unknown) => notify(String(e))) },
    {
      id: 'bookmark-here',
      label: tx('Закладка на заголовок или блок под курсором'),
      run: () => {
        const editor = ctx.activeEditor()
        const line = editor ? editor.state.doc.lineAt(editor.state.selection.main.head).text : ''
        vault.addBookmark(lineBookmark(file.id, line) ?? { kind: 'file', id: file.id })
      },
    },
  ]
}
