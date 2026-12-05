// Tags panel: nested tag tree with counts, sorting, renaming across the vault and nesting by drag.
// A rename is a normal edit in every note that has the tag, so colleagues get it live.
import { useState } from 'react'
import { ChevronRight, Pencil, Search } from 'lucide'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { nestTag, renameTag, sortTagTree, tagTree, type TagNode } from './vaultRefactor'
import type { Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

const SORT_KEY = 'bedrock.tags.sort'
const COLLAPSED_KEY = 'bedrock.tags.collapsed'
const DRAG_TAG = 'application/x-bedrock-tag'
const VALID_TAG = /^(?!.*\/\/)[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*$/u

/** Renames `from` (and its nested tags) in every note; returns how many notes changed. */
export function renameTagInVault(vault: Vault, from: string, to: string): number {
  let changed = 0
  for (const n of vault.list()) {
    const text = vault.text(n.id)
    const next = renameTag(text, from, to)
    if (next !== text) {
      vault.replaceText(n.id, next)
      changed++
    }
  }
  return changed
}

/** Asks, then renames; problems are reported with alert. */
async function rename(vault: Vault, from: string, to: string) {
  to = to.trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '')
  if (!to || to.toLowerCase() === from.toLowerCase()) return
  if (!VALID_TAG.test(to)) return void notify(tx('Недопустимый тег: буквы, цифры, _ - /, хотя бы один не цифровой символ, без пробелов'))
  if (
    !(await confirmDialog({
      title: tx('Переименовать тег?'),
      message: tx("Переименовать #{0} в #{1} во всех заметках (вложенные теги тоже)?", from, to),
      confirmLabel: tx('Переименовать'),
    }))
  ) return
  renameTagInVault(vault, from, to)
}

export function TagsView({ vault, onTag }: { vault: Vault; onTag: (tag: string) => void }) {
  const [sort, setSort] = useState<'name' | 'count'>(() => (localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'count'))
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')))
  const [renaming, setRenaming] = useState<string | null>(null)
  const tree = sortTagTree(tagTree(vault.notesWithText().filter((n) => !vault.isExcluded(n.path)).map((n) => n.tags)), sort)

  const toggle = (tag: string) => {
    const next = new Set(collapsed)
    if (!next.delete(tag.toLowerCase())) next.add(tag.toLowerCase())
    setCollapsed(next)
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
  }
  const drop = (e: React.DragEvent, parent: string) => {
    const tag = e.dataTransfer.getData(DRAG_TAG)
    if (!tag) return
    e.preventDefault()
    e.stopPropagation()
    const to = nestTag(tag, parent)
    if (to) rename(vault, tag, to)
  }

  const rows = (nodes: TagNode[], depth: number): React.ReactNode =>
    nodes.map((n) => {
      const open = !collapsed.has(n.tag.toLowerCase())
      return (
        <div key={n.tag}>
          <div
            className="tag-tree-row"
            style={{ paddingLeft: 4 + depth * 14 }}
            draggable={renaming !== n.tag}
            onDragStart={(e) => e.dataTransfer.setData(DRAG_TAG, n.tag)}
            onDragOver={(e) => (e.preventDefault(), e.currentTarget.classList.add('drop'))}
            onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
            onDrop={(e) => (e.currentTarget.classList.remove('drop'), drop(e, n.tag))}
            onClick={() => renaming !== n.tag && onTag(n.tag)}
            onContextMenu={(e) =>
              showContextMenu(e, [
                { label: tx('Искать по тегу'), icon: Search, run: () => onTag(n.tag) },
                { label: tx('Переименовать…'), icon: Pencil, run: () => setRenaming(n.tag) },
                ...(n.tag.includes('/') ? [{ label: tx('Вынести на верхний уровень'), run: () => rename(vault, n.tag, nestTag(n.tag, '')!) }] : []),
              ])
            }
          >
            <span className={`chevron${open ? ' open' : ''}`} onClick={(e) => (e.stopPropagation(), toggle(n.tag))} style={{ visibility: n.children.length ? 'visible' : 'hidden' }}>
              <Icon icon={ChevronRight} size={14} />
            </span>
            {renaming === n.tag ? (
              <input
                className="rename"
                autoFocus
                defaultValue={n.tag}
                onClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.target.select()}
                onBlur={() => setRenaming(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setRenaming(null)
                    rename(vault, n.tag, e.currentTarget.value)
                  } else if (e.key === 'Escape') setRenaming(null)
                }}
              />
            ) : (
              <span className="tag" title={`#${n.tag}`}>#{n.name}</span>
            )}
            <button className="row-action" title={tx("Переименовать")} aria-label={tx("Переименовать тег")} onClick={(e) => (e.stopPropagation(), setRenaming(n.tag))}>
              <Icon icon={Pencil} size={13} />
            </button>
            <span className="muted">{n.count}</span>
          </div>
          {open && rows(n.children, depth + 1)}
        </div>
      )
    })

  return (
    <div className="panel" onDragOver={(e) => e.preventDefault()} onDrop={(e) => drop(e, '')}>
      <div className="view-head">
        <span>{tx("Тегов: ")}{tree.length}</span>
        <span className="spacer" />
        <select
          value={sort}
          aria-label={tx("Сортировка тегов")}
          onChange={(e) => {
            const v = e.target.value as 'name' | 'count'
            setSort(v)
            localStorage.setItem(SORT_KEY, v)
          }}
        >
          <option value="count">{tx("По количеству")}</option>
          <option value="name">{tx("По имени")}</option>
        </select>
      </div>
      {!tree.length && <div className="muted">{tx("Тегов пока нет")}</div>}
      {rows(tree, 0)}
    </div>
  )
}
