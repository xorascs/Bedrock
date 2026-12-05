import { useEffect, useMemo, useRef, useState } from 'react'
import { Pin } from 'lucide'
import { Icon } from './Icon'
import { displayName } from './links'
import { fuzzyScore } from './search'
import type { Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

export type PaletteItem = {
  id: string
  label: string
  detail?: string
  hotkey?: string
  /** Other names the item is found by (a note's frontmatter `aliases`); the matching one is shown. */
  aliases?: string[]
  /** Listed after everything else (excluded files). */
  demoted?: boolean
}

type Props = {
  placeholder: string
  items: PaletteItem[]
  /** `inNewTab`: picked with Ctrl+Enter or Ctrl-click. */
  onPick: (item: PaletteItem, inNewTab?: boolean) => void
  /** Shift+Enter: create from the typed text (quick switcher). */
  onCreate?: (text: string) => void
  onClose: () => void
  /** localStorage key: picked items are remembered and listed first while the query is empty (personal). */
  recentKey?: string
  /** localStorage key: items can be pinned (pinned first while the query is empty). */
  pinKey?: string
}

const readIds = (key?: string): string[] => {
  if (!key) return []
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]')
  } catch {
    return []
  }
}

/** Remembers `id` as recently used under `key` (also for opens outside the palette, e.g. the quick switcher's list). */
export function rememberRecent(key: string, id: string) {
  localStorage.setItem(key, JSON.stringify([id, ...readIds(key).filter((x) => x !== id)].slice(0, 30)))
}

/** Quick switcher items: notes with their frontmatter aliases; excluded files demoted. */
export function switcherItems(vault: Vault): PaletteItem[] {
  return vault.notesWithText().map((n) => {
    const a = n.props.aliases
    return {
      id: n.id,
      label: displayName(n.path),
      detail: n.path.includes('/') ? n.path.replace(/\.md$/, '') : undefined,
      aliases: (Array.isArray(a) ? a : a ? [a] : []).map(String),
      demoted: vault.isExcluded(n.path),
    }
  })
}

/** Modal list with fuzzy filtering: the quick switcher (Ctrl+O) and the command palette (Ctrl+P). */
export function Palette({ placeholder, items, onPick, onCreate, onClose, recentKey, pinKey }: Props) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [pinned, setPinned] = useState(() => readIds(pinKey))
  const list = useRef<HTMLUListElement>(null)

  const shown = useMemo(() => {
    if (!query.trim()) {
      const rank = (item: PaletteItem) => {
        const p = pinned.indexOf(item.id)
        if (p >= 0) return p
        const r = readIds(recentKey).indexOf(item.id)
        return r >= 0 ? 1000 + r : item.demoted ? 1e7 : 1e6
      }
      return items
        .map((item, i) => ({ item, rank: rank(item), i }))
        .sort((a, b) => a.rank - b.rank || a.i - b.i)
        .slice(0, 200)
        .map((x) => ({ item: x.item, alias: undefined as string | undefined }))
    }
    return items
      .map((item) => {
        let score = fuzzyScore(query, `${item.label} ${item.detail ?? ''}`)
        let alias: string | undefined
        for (const a of item.aliases ?? []) {
          const s = fuzzyScore(query, a)
          if (s !== null && (score === null || s > score)) {
            score = s
            alias = a
          }
        }
        return { item, alias, score: score === null ? null : score - (item.demoted ? 1000 : 0) }
      })
      .filter((x) => x.score !== null)
      .sort((a, b) => b.score! - a.score!)
      .slice(0, 200)
  }, [items, query, pinned, recentKey])

  useEffect(() => {
    setSelected(0)
  }, [query])
  useEffect(() => {
    void list.current?.children[selected]?.scrollIntoView({ block: 'nearest' }) // returns a Promise in new Chromium: keep it out of the effect's return
  }, [selected])

  const pick = (item: PaletteItem | undefined, inNewTab = false) => {
    if (!item) return
    if (recentKey) rememberRecent(recentKey, item.id)
    onClose()
    onPick(item, inNewTab)
  }
  const togglePin = (id: string) => {
    if (!pinKey) return
    const next = pinned.includes(id) ? pinned.filter((x) => x !== id) : [...pinned, id]
    setPinned(next)
    localStorage.setItem(pinKey, JSON.stringify(next))
  }

  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette">
        <input
          autoFocus
          placeholder={placeholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setSelected((s) => Math.min(s + 1, shown.length - 1))
            else if (e.key === 'ArrowUp') setSelected((s) => Math.max(s - 1, 0))
            else if (e.key === 'Escape') onClose()
            else if (e.key === 'Enter' && e.shiftKey && onCreate && query.trim()) {
              onClose()
              onCreate(query.trim())
            } else if (e.key === 'Enter') pick(shown[selected]?.item, e.ctrlKey || e.metaKey)
            else return
            e.preventDefault()
          }}
        />
        <ul ref={list}>
          {shown.map(({ item, alias }, i) => (
            <li
              key={item.id}
              className={[i === selected && 'selected', item.demoted && 'demoted'].filter(Boolean).join(' ') || undefined}
              onMouseMove={() => setSelected(i)}
              onClick={(e) => pick(item, e.ctrlKey || e.metaKey)}
            >
              <span className="grow">
                <span>{item.label}</span>
                {alias && <span className="alias">↳ {alias}</span>}
                {item.detail && <span className="muted">{item.detail}</span>}
              </span>
              {item.hotkey && <kbd>{item.hotkey}</kbd>}
              {pinKey && (
                <button
                  className={`pin${pinned.includes(item.id) ? ' on' : ''}`}
                  title={pinned.includes(item.id) ? tx('Открепить') : tx('Закрепить сверху')}
                  aria-label={pinned.includes(item.id) ? tx('Открепить') : tx('Закрепить')}
                  onClick={(e) => (e.stopPropagation(), togglePin(item.id))}
                >
                  <Icon icon={Pin} size={13} />
                </button>
              )}
            </li>
          ))}
          {!shown.length && <li className="muted">{onCreate ? tx('Ничего не найдено. Shift+Enter — создать заметку') : tx('Ничего не найдено')}</li>}
        </ul>
        {onCreate && <div className="palette-hint muted">{tx("↵ открыть · Ctrl+↵ в новой вкладке · Shift+↵ создать · Esc закрыть")}</div>}
      </div>
    </div>
  )
}
