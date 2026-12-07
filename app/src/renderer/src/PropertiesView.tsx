// All properties of the vault + active File properties panel; search, sort, rename, delete, and change type across vault.
import { useEffect, useRef, useState } from 'react'
import { Pencil, Replace, SlidersHorizontal, Trash2 } from 'lucide'
import { canvasProperties, setCanvasProperties } from '../../../../shared/canvas.ts'
import { confirmDialog } from './ConfirmDialog'
import { showContextMenu } from './ContextMenu'
import { notify } from './notice'
import { Icon } from './Icon'
import { frontmatterProps, parsePropsYaml, readFrontmatter, renderProperties, stringifyPropsYaml, withFrontmatter } from './properties'
import { convertValue, PROPERTY_KINDS, type PropertyKind, setPropertyType } from './propertyTypes'
import { onRenderChange } from './renderSettings'
import { deleteProperty, PROPERTY_TYPES, renameProperty, vaultProperties } from './vaultRefactor'
import { WranglerModal, type WranglerInitial } from './WranglerModal'
import { docKind, type Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

const SORT_KEY = 'bedrock.properties.sort'

/** Renames property `from` in every note's frontmatter; notes that already have `to` are left alone (returned). */
export function renamePropertyInVault(vault: Vault, from: string, to: string): { changed: number; skipped: number } {
  let changed = 0
  let skipped = 0
  for (const n of vault.list()) {
    const text = vault.text(n.id)
    const next = renameProperty(text, from, to)
    if (next !== text) {
      vault.replaceText(n.id, next)
      changed++
    } else {
      const props = frontmatterProps(text)
      if (from in props && to in props) skipped++
    }
  }
  const types = vault.meta.getMap<string>('propertyTypes')
  const type = types.get(from.toLowerCase())
  if (changed && type && !types.has(to.toLowerCase())) {
    vault.meta.transact(() => {
      types.set(to.toLowerCase(), type)
      types.delete(from.toLowerCase())
    })
  }
  return { changed, skipped }
}

/** Deletes property `name` from every note's frontmatter across the vault. */
export function deletePropertyInVault(vault: Vault, name: string): number {
  let changed = 0
  for (const n of vault.list()) {
    const text = vault.text(n.id)
    const next = deleteProperty(text, name)
    if (next !== text) {
      vault.replaceText(n.id, next)
      changed++
    }
  }
  vault.meta.getMap<string>('propertyTypes').delete(name.toLowerCase())
  return changed
}

/** Changes the vault-wide type of property `name` and converts existing values. */
export function changePropertyTypeInVault(vault: Vault, name: string, kind: PropertyKind) {
  setPropertyType(name, kind)
  for (const n of vault.list()) {
    const text = vault.text(n.id)
    const props = frontmatterProps(text)
    if (!(name in props)) continue
    vault.setProperty(n.id, name, convertValue(props[name], kind))
  }
}

/** Obsidian's "File properties" sidebar view for the active note or canvas. */
export function FilePropertiesView({ vault, id, openDate }: { vault: Vault; id: string | null; openDate?: (d: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const entry = id ? vault.entry(id) : undefined
  const kind = entry ? docKind(entry.path) : null
  const text = id && kind === 'note' ? vault.text(id) : ''
  const doc = id && kind === 'canvas' ? vault.doc(id) : undefined
  const [tick, setTick] = useState(0)
  useEffect(() => onRenderChange(() => setTick((t) => t + 1)), [])
  useEffect(() => {
    if (!doc) return
    const bump = () => setTick((t) => t + 1)
    doc.on('update', bump)
    return () => doc.off('update', bump)
  }, [doc])

  useEffect(() => {
    const el = host.current
    if (!el || !id) return
    if (kind === 'canvas' && doc) {
      const yaml = stringifyPropsYaml(canvasProperties(doc))
      const panel = renderProperties(yaml, (nextYaml) => setCanvasProperties(doc, parsePropsYaml(nextYaml)), { openDate })
      if (panel) el.replaceChildren(panel)
      else el.replaceChildren()
      return
    }
    if (kind !== 'note') return el.replaceChildren()
    const fm = readFrontmatter(text)
    const panel = renderProperties(fm?.yaml ?? '', (yaml) => vault.replaceText(id, withFrontmatter(vault.text(id), yaml)), { openDate })
    if (panel) el.replaceChildren(panel)
    else el.replaceChildren()
  }, [vault, id, kind, text, doc, openDate, tick])

  if (!id || (kind !== 'note' && kind !== 'canvas')) return <div className="panel muted">{tx('Нет открытой заметки')}</div>
  return <div className="panel file-props-panel" ref={host} />
}

export function PropertiesView({ vault, onSearch, activeId, openDate }: { vault: Vault; onSearch: (query: string) => void; activeId?: string | null; openDate?: (d: string) => void }) {
  const [tab, setTab] = useState<'all' | 'file'>('all')
  const [sort, setSort] = useState<'name' | 'count'>(() => (localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'count'))
  const [filter, setFilter] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [wrangler, setWrangler] = useState<WranglerInitial | null>(null)
  const types = vault.meta.getMap<string>('propertyTypes').toJSON() as Record<string, string>
  const q = filter.trim().toLowerCase()
  const list = vaultProperties(
    [
      ...vault.notesWithText().filter((n) => !vault.isExcluded(n.path)).map((n) => n.props),
      ...vault.canvasesWithMeta().filter((c) => !vault.isExcluded(c.path)).map((c) => c.props),
    ],
    types,
  )
    .filter((p) => !q || p.name.toLowerCase().includes(q))
    .sort((a, b) => (sort === 'count' ? b.count - a.count : 0) || a.name.localeCompare(b.name))

  const rename = async (from: string, to: string) => {
    setRenaming(null)
    to = to.trim()
    if (!to || to === from) return
    if (/[:#\n]/.test(to)) return void notify(tx('Имя свойства не может содержать : # и переносы строк'))
    if (
      !(await confirmDialog({
        title: tx('Переименовать свойство?'),
        message: tx("Переименовать свойство «{0}» в «{1}» во всех заметках?", from, to),
        confirmLabel: tx('Переименовать'),
      }))
    ) return
    const { skipped } = renamePropertyInVault(vault, from, to)
    if (skipped) notify(tx("В {0} заметк(ах) уже есть «{1}» — там «{2}» оставлено как есть.", skipped, to, from), 'info')
  }

  const remove = async (name: string) => {
    if (
      !(await confirmDialog({
        title: tx('Удалить свойство?'),
        message: tx('Удалить свойство «{0}» из всех заметок хранилища?', name),
        confirmLabel: tx('Удалить'),
        danger: true,
      }))
    ) return
    deletePropertyInVault(vault, name)
  }

  return (
    <div className="panel">
      <div className="view-head">
        <button className={`pill-btn${tab === 'all' ? ' is-on' : ''}`} onClick={() => setTab('all')}>{tx('Все')} ({list.length})</button>
        <button className={`pill-btn${tab === 'file' ? ' is-on' : ''}`} onClick={() => setTab('file')}>{tx('Файл')}</button>
        <span className="spacer" />
        {tab === 'all' && (
          <>
            <button className="icon-btn" title={tx('Массовые правки тегов и свойств')} aria-label={tx('Массовые правки тегов и свойств')} onClick={() => setWrangler({ action: 'set-prop' })}>
              <Icon icon={SlidersHorizontal} size={14} />
            </button>
            <select
              value={sort}
              aria-label={tx("Сортировка свойств")}
              onChange={(e) => {
                const v = e.target.value as 'name' | 'count'
                setSort(v)
                localStorage.setItem(SORT_KEY, v)
              }}
            >
              <option value="count">{tx("По количеству")}</option>
              <option value="name">{tx("По имени")}</option>
            </select>
          </>
        )}
      </div>
      {tab === 'file' ? (
        <FilePropertiesView vault={vault} id={activeId ?? null} openDate={openDate} />
      ) : (
        <>
          <input className="panel-search" placeholder={tx('Фильтр свойств…')} value={filter} onChange={(e) => setFilter(e.target.value)} />
          {!list.length && <div className="muted">{tx("В заметках пока нет свойств")}</div>}
          {list.map((p) => (
            <div key={p.name} className="prop-row" title={tx("Искать [{0}]", p.name)} onClick={() => renaming !== p.name && onSearch(`[${p.name}]`)}>
              {renaming === p.name ? (
                <input
                  className="rename"
                  autoFocus
                  defaultValue={p.name}
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onBlur={() => setRenaming(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void rename(p.name, e.currentTarget.value)
                    else if (e.key === 'Escape') setRenaming(null)
                  }}
                />
              ) : (
                <span className="name">{p.name}</span>
              )}
              <button
                className="type type-btn"
                title={tx('Изменить тип свойства')}
                onClick={(e) => {
                  e.stopPropagation()
                  showContextMenu(
                    e,
                    PROPERTY_KINDS.filter((k) => k.kind !== 'tags' || p.name === 'tags').map((k) => ({
                      label: k.kind === p.type ? `${k.label} ✓` : k.label,
                      run: () => changePropertyTypeInVault(vault, p.name, k.kind),
                    })),
                  )
                }}
              >
                {PROPERTY_TYPES[p.type]}
              </button>
              <button className="row-action" title={tx("Заменить значение во всех заметках")} aria-label={tx("Заменить значение свойства")} onClick={(e) => (e.stopPropagation(), setWrangler({ action: 'replace-prop', prop: p.name }))}>
                <Icon icon={Replace} size={13} />
              </button>
              <button className="row-action" title={tx("Переименовать во всех заметках")} aria-label={tx("Переименовать свойство")} onClick={(e) => (e.stopPropagation(), setRenaming(p.name))}>
                <Icon icon={Pencil} size={13} />
              </button>
              <button className="row-action" title={tx("Удалить во всех заметках")} aria-label={tx("Удалить свойство")} onClick={(e) => (e.stopPropagation(), void remove(p.name))}>
                <Icon icon={Trash2} size={13} />
              </button>
              <span className="muted">{p.count}</span>
            </div>
          ))}
        </>
      )}
      {wrangler && <WranglerModal vault={vault} initial={wrangler} onClose={() => setWrangler(null)} />}
    </div>
  )
}
