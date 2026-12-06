// Shared bookmarks panel: files, folders, searches, headings, blocks, graphs, links; nested groups; drag to reorder.
import { Bookmark as BookmarkIcon, ChevronRight, File, FileText, Folder, FolderPlus, Hash, Heading, Link, Pencil, Plus, Search, Trash2, Waypoints, X } from 'lucide'
import { useState } from 'react'
import type { AppCtx } from './appContext'
import { type Bookmark, type BookmarkNode, bookmarkTree } from './bookmarkModel'
import { type MenuItem, showContextMenu } from './ContextMenu'
import { draggedKeys, InlineInput, revealInExplorer } from './Explorer'
import { Icon } from './Icon'
import { displayName, headings } from './links'
import { isLongPressSuppressed, longPressHandlers } from './mobile'
import { notify } from './notice'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

const BM_DRAG = 'application/x-bedrock-bookmark'
const collapsedKey = 'bedrock.bookmarkGroups'

type Props = {
  vault: Vault
  onOpenNote: (id: string, line?: number) => void
  onSearch: (query: string) => void
  /** Needed to open graph bookmarks and add the current file. */
  ctx?: AppCtx
}

const ICONS = { note: FileText, file: FileText, folder: Folder, search: Search, heading: Heading, block: Hash, graph: Waypoints, link: Link, group: Folder }

export function BookmarksPanel({ vault, onOpenNote, onSearch, ctx }: Props) {
  const items = vault.bookmarks.toArray()
  const [collapsed, setCollapsedState] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(collapsedKey) ?? '[]')))
  const [renaming, setRenaming] = useState<number | null>(null)
  const [addingLink, setAddingLink] = useState(false)

  const toggle = (id: string) => {
    const next = new Set(collapsed)
    if (!next.delete(id)) next.add(id)
    setCollapsedState(next)
    localStorage.setItem(collapsedKey, JSON.stringify([...next]))
  }

  const pathOf = (id: string) => vault.entry(id)?.path
  /** Text shown for a bookmark; undefined when its file is gone. */
  const label = (b: Bookmark): string | undefined => {
    if (b.title) return b.title
    switch (b.kind) {
      case 'note':
      case 'file':
        return pathOf(b.id) && displayName(pathOf(b.id)!)
      case 'folder':
        return b.path.slice(0, -1)
      case 'search':
        return b.query
      case 'heading':
        return pathOf(b.id) && `${displayName(pathOf(b.id)!)} › ${b.heading}`
      case 'block':
        return pathOf(b.id) && `${displayName(pathOf(b.id)!)} › ^${b.block}`
      case 'graph':
        return b.id ? pathOf(b.id) && tx("Граф: {0}", displayName(pathOf(b.id)!)) : tx('Граф хранилища')
      case 'link':
        return b.url
      case 'group':
        return b.title
    }
  }

  const open = (b: Bookmark) => {
    switch (b.kind) {
      case 'note':
      case 'file':
        return onOpenNote(b.id)
      case 'folder':
        ctx?.showLeft('files')
        return revealInExplorer(b.path)
      case 'search':
        return onSearch(b.query)
      case 'heading': {
        const h = headings(vault.text(b.id)).find((x) => x.text === b.heading)
        return onOpenNote(b.id, h?.line)
      }
      case 'block': {
        const line = vault.text(b.id).split('\n').findIndex((l) => new RegExp(`\\s\\^${b.block}\\s*$`).test(l))
        return onOpenNote(b.id, line >= 0 ? line : undefined)
      }
      case 'graph':
        return ctx?.setView(b.id ? { kind: 'local', id: b.id } : { kind: 'graph' })
      case 'link':
        return void window.open(b.url)
    }
  }

  const newGroup = (parent?: string) => {
    vault.addBookmark({ kind: 'group', id: crypto.randomUUID(), title: tx('Новая группа') }, parent)
    setRenaming(vault.bookmarks.length - 1)
  }

  /** Drop target: a group takes items in; another item takes them before it, in its group. */
  const drop = (e: React.DragEvent, target?: BookmarkNode) => {
    const into = target?.b.kind === 'group' ? target.b.id : target?.b.group
    const before = target && target.b.kind !== 'group' ? target.index : undefined
    const moved = e.dataTransfer.getData(BM_DRAG)
    const keys = moved ? null : draggedKeys(e)
    if (!moved && !keys) return
    e.preventDefault()
    e.stopPropagation()
    if (moved) return vault.moveBookmark(Number(moved), into, before)
    for (const k of keys!) vault.addBookmark(k.endsWith('/') ? { kind: 'folder', path: k } : { kind: 'file', id: k }, into)
  }
  const accepts = (e: React.DragEvent) => e.dataTransfer.types.some((t) => t === BM_DRAG || t === 'application/x-bedrock-items' || t === 'application/x-bedrock-note')

  const addMenu = (e: React.MouseEvent) =>
    showContextMenu(e, [
      { label: tx('Новая группа'), icon: FolderPlus, run: () => newGroup() },
      ...(ctx?.activeFile ? [{ label: tx('Текущий файл'), icon: File, run: () => vault.addBookmark({ kind: 'file', id: ctx.activeFile!.id }) }] : []),
      { label: tx('Граф хранилища'), icon: Waypoints, run: () => vault.addBookmark({ kind: 'graph' }) },
      { label: tx('Ссылку (URL)…'), icon: Link, run: () => setAddingLink(true) },
    ])

  const rowMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, n: BookmarkNode) => {
    e.stopPropagation?.()
    const items: MenuItem[] = [
      { label: tx('Переименовать'), icon: Pencil, run: () => setRenaming(n.index) },
      ...(n.b.kind === 'group' ? [{ label: tx('Новая группа внутри'), icon: FolderPlus, run: () => newGroup((n.b as { id: string }).id) }] : []),
      ...(n.b.group ? [{ label: tx('Вынести из группы'), icon: BookmarkIcon, run: () => vault.moveBookmark(n.index, undefined) }] : []),
      { separator: true },
      { label: n.b.kind === 'group' ? tx('Удалить группу с содержимым') : tx('Убрать из закладок'), icon: Trash2, danger: true, run: () => vault.removeBookmark(n.index) },
    ]
    showContextMenu(e, items)
  }

  const row = (n: BookmarkNode, depth: number) => {
    const b = n.b
    const text = label(b)
    const group = b.kind === 'group' ? b.id : null
    const lp = longPressHandlers((pos) => rowMenu(pos, n))
    return (
      <div key={n.index}>
        <div
          className={`tree-row bookmark-row${text === undefined ? ' gone' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={text === undefined ? tx('Файл удалён') : b.kind === 'link' ? b.url : text}
          draggable={renaming !== n.index}
          onDragStart={(e) => e.dataTransfer.setData(BM_DRAG, String(n.index))}
          onDragOver={(e) => accepts(e) && (e.preventDefault(), e.currentTarget.classList.add('drop'))}
          onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
          onDrop={(e) => (e.currentTarget.classList.remove('drop'), drop(e, n))}
          onClick={() => !isLongPressSuppressed() && (group ? toggle(group) : text !== undefined && open(b))}
          onContextMenu={(e) => rowMenu(e, n)}
          {...lp}
        >
          {group ? (
            <span className={`chevron${collapsed.has(group) ? '' : ' open'}`}><Icon icon={ChevronRight} size={14} /></span>
          ) : (
            <Icon icon={ICONS[b.kind]} size={15} />
          )}
          {renaming === n.index ? (
            <InlineInput
              value={text ?? ''}
              onDone={(title) => {
                setRenaming(null)
                if (title !== null && title !== text) vault.updateBookmark(n.index, { title })
              }}
            />
          ) : (
            <span className="name">{text ?? tx('Файл удалён')}</span>
          )}
          <button className="row-action" title={tx("Убрать из закладок")} aria-label={tx("Убрать из закладок")} onClick={(e) => (e.stopPropagation(), vault.removeBookmark(n.index))}>
            <Icon icon={X} size={14} />
          </button>
        </div>
        {group && !collapsed.has(group) && n.children.map((c) => row(c, depth + 1))}
      </div>
    )
  }

  return (
    <div className="panel bookmarks" onDragOver={(e) => accepts(e) && e.preventDefault()} onDrop={(e) => drop(e)}>
      <div className="explorer-bar">
        <span className="muted bookmarks-title">{tx("Общие закладки")}</span>
        <button className="icon-btn" title={tx("Добавить…")} aria-label={tx("Добавить закладку")} onClick={addMenu}><Icon icon={Plus} size={15} /></button>
      </div>
      {addingLink && (
        <input
          autoFocus
          placeholder={tx("https://… и Enter")}
          onBlur={() => setAddingLink(false)}
          onKeyDown={(e) => {
            const url = e.currentTarget.value.trim()
            if (e.key === 'Escape') setAddingLink(false)
            if (e.key !== 'Enter') return
            if (!/^https?:\/\/\S+$/.test(url)) return void notify(tx('Нужен адрес, начинающийся с http:// или https://'))
            vault.addBookmark({ kind: 'link', url })
            setAddingLink(false)
          }}
        />
      )}
      {!items.length && <div className="muted">{tx("Закладок нет. Перетащите сюда файлы из дерева, добавьте заметку значком закладки в её шапке или сохраните поиск.")}</div>}
      {bookmarkTree(items).map((n) => row(n, 0))}
    </div>
  )
}
