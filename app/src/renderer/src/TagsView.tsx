// Tags panel: nested tag tree with counts, sorting, renaming across the vault and nesting by drag.
// A rename is a normal edit in every note that has the tag, so colleagues get it live.
import { useState } from 'react'
import { ChevronRight, Pencil, Search, SlidersHorizontal, Trash2 } from 'lucide'
import { canvasNodes, canvasProperties, ensureCardText, nodeText, setCanvasProperties, setCardText } from '../../../../shared/canvas.ts'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { parsePropsYaml, stringifyPropsYaml } from './properties'
import { deleteTag, nestTag, renameTag, sortTagTree, tagTree, type TagNode } from './vaultRefactor'
import { WranglerModal, type WranglerInitial } from './WranglerModal'
import { docKind, type Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

const SORT_KEY = 'bedrock.tags.sort'
const COLLAPSED_KEY = 'bedrock.tags.collapsed'
const DRAG_TAG = 'application/x-bedrock-tag'
const VALID_TAG = /^(?!.*\/\/)[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*$/u

/** Applies a tag transform (`renameTag` / `deleteTag`) across a `.canvas` file's text cards and properties. */
function transformCanvasTag(vault: Vault, id: string, fn: (text: string) => string): boolean {
  const doc = vault.doc(id)
  if (!doc) return false
  let touched = false
  for (const node of canvasNodes(doc).values()) {
    if (node.type !== 'text') continue
    const before = nodeText(doc, node)
    const after = fn(before)
    if (after !== before) {
      ensureCardText(doc, node.id)
      setCardText(doc, node.id, after)
      touched = true
    }
  }
  const props = canvasProperties(doc)
  if (Object.keys(props).length) {
    const fakeNote = `---\n${stringifyPropsYaml(props)}---\n`
    const after = fn(fakeNote)
    if (after !== fakeNote) {
      const m = /^---\n([\s\S]*?)---\n/.exec(after)
      setCanvasProperties(doc, parsePropsYaml(m ? m[1] : ''))
      touched = true
    }
  }
  return touched
}

/** Renames `from` (and its nested tags) in every note and canvas; returns how many files changed. */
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
  for (const f of vault.allFiles()) {
    if (docKind(f.path) === 'canvas' && transformCanvasTag(vault, f.id, (t) => renameTag(t, from, to))) changed++
  }
  return changed
}

/** Deletes `tag` (and its nested tags) in every note and canvas; returns how many files changed. */
export function deleteTagInVault(vault: Vault, tag: string): number {
  let changed = 0
  for (const n of vault.list()) {
    const text = vault.text(n.id)
    const next = deleteTag(text, tag)
    if (next !== text) {
      vault.replaceText(n.id, next)
      changed++
    }
  }
  for (const f of vault.allFiles()) {
    if (docKind(f.path) === 'canvas' && transformCanvasTag(vault, f.id, (t) => deleteTag(t, tag))) changed++
  }
  return changed
}

/** Asks, then deletes `tag` across the vault. */
async function removeTag(vault: Vault, tag: string) {
  if (
    !(await confirmDialog({
      title: tx('Удалить тег?'),
      message: tx('Удалить #{0} (и вложенные теги) из всех заметок хранилища?', tag),
      confirmLabel: tx('Удалить'),
      danger: true,
    }))
  ) return
  const changed = deleteTagInVault(vault, tag)
  if (changed) notify(tx('Обновлено заметок: {0}', changed), 'info')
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
  const [wrangler, setWrangler] = useState<WranglerInitial | null>(null)
  const allTagged = [
    ...vault.notesWithText().filter((n) => !vault.isExcluded(n.path)).map((n) => n.tags),
    ...vault.canvasesWithMeta().filter((c) => !vault.isExcluded(c.path)).map((c) => c.tags),
  ]
  const tree = sortTagTree(tagTree(allTagged), sort)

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
                { separator: true },
                { label: tx('Удалить во всех заметках'), icon: Trash2, danger: true, run: () => void removeTag(vault, n.tag) },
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
            <button className="row-action" title={tx("Удалить во всех заметках")} aria-label={tx("Удалить тег")} onClick={(e) => (e.stopPropagation(), void removeTag(vault, n.tag))}>
              <Icon icon={Trash2} size={13} />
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
        <button className="icon-btn" title={tx('Массовые правки тегов и свойств')} aria-label={tx('Массовые правки тегов и свойств')} onClick={() => setWrangler({ action: 'add-tag' })}>
          <Icon icon={SlidersHorizontal} size={14} />
        </button>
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
      {wrangler && <WranglerModal vault={vault} initial={wrangler} onClose={() => setWrangler(null)} />}
    </div>
  )
}
