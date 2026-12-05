// All properties of the vault with their type and how many notes use them; sorting, renaming across the vault.
import { useState } from 'react'
import { Pencil } from 'lucide'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { Icon } from './Icon'
import { frontmatterProps } from './properties'
import { PROPERTY_TYPES, renameProperty, vaultProperties } from './vaultRefactor'
import type { Vault } from './vault'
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
  const types = vault.meta.getMap<string>('propertyTypes') // the type goes with the name
  const type = types.get(from.toLowerCase())
  if (changed && type && !types.has(to.toLowerCase())) {
    vault.meta.transact(() => {
      types.set(to.toLowerCase(), type)
      types.delete(from.toLowerCase())
    })
  }
  return { changed, skipped }
}

export function PropertiesView({ vault, onSearch }: { vault: Vault; onSearch: (query: string) => void }) {
  const [sort, setSort] = useState<'name' | 'count'>(() => (localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'count'))
  const [renaming, setRenaming] = useState<string | null>(null)
  const types = vault.meta.getMap<string>('propertyTypes').toJSON() as Record<string, string>
  const list = vaultProperties(
    vault.notesWithText().filter((n) => !vault.isExcluded(n.path)).map((n) => n.props),
    types,
  ).sort((a, b) => (sort === 'count' ? b.count - a.count : 0) || a.name.localeCompare(b.name))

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

  return (
    <div className="panel">
      <div className="view-head">
        <span>{tx("Свойств: ")}{list.length}</span>
        <span className="spacer" />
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
      </div>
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
                if (e.key === 'Enter') rename(p.name, e.currentTarget.value)
                else if (e.key === 'Escape') setRenaming(null)
              }}
            />
          ) : (
            <span className="name">{p.name}</span>
          )}
          <span className="type">{PROPERTY_TYPES[p.type]}</span>
          <button className="row-action" title={tx("Переименовать во всех заметках")} aria-label={tx("Переименовать свойство")} onClick={(e) => (e.stopPropagation(), setRenaming(p.name))}>
            <Icon icon={Pencil} size={13} />
          </button>
          <span className="muted">{p.count}</span>
        </div>
      ))}
    </div>
  )
}
