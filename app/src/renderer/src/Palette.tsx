import { useEffect, useMemo, useRef, useState } from 'react'
import { Pin, Plus, X } from 'lucide'
import { Icon } from './Icon'
import { displayName, linkTargets, noteDisplayTitle, resolveLink } from './links'
import { useBackHandler } from './mobile'
import { renderSettings } from './renderSettings'
import { fuzzyScore } from './search'
import { docKind, type Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

export type PaletteItem = {
  id: string
  label: string
  detail?: string
  hotkey?: string
  /** Other names the item is found by (a note's frontmatter `aliases`); the matching one is shown. */
  aliases?: string[]
  /** Listed after everything else (excluded files / unresolved links). */
  demoted?: boolean
}

type Props = {
  placeholder: string
  items: PaletteItem[]
  /** `inNewTab`: picked with Ctrl+Enter or Ctrl-click; `split`: Ctrl+Alt+Enter. */
  onPick: (item: PaletteItem, inNewTab?: boolean, split?: boolean) => void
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

const SWITCHER_OPTS_KEY = 'bedrock.switcher.opts'
export type SwitcherOpts = { attachments: boolean; unresolved: boolean }
export function getSwitcherOpts(): SwitcherOpts {
  try {
    return { attachments: true, unresolved: true, ...JSON.parse(localStorage.getItem(SWITCHER_OPTS_KEY) ?? '{}') }
  } catch {
    return { attachments: true, unresolved: true }
  }
}

/** Quick switcher items: notes (with aliases), canvases, bases, attachments and unresolved links; excluded files demoted. */
export function switcherItems(vault: Vault, opts: SwitcherOpts = getSwitcherOpts()): PaletteItem[] {
  const notes = vault.notesWithText()
  const noteMap = new Map(notes.map((n) => [n.id, n]))
  const all = vault.allFiles()
  const items: PaletteItem[] = []
  const titleMode = renderSettings().noteTitleSource
  for (const f of all) {
    if (!vault.isShown(f.path)) continue
    const kind = docKind(f.path)
    if (!kind && !opts.attachments) continue
    const n = noteMap.get(f.id)
    const a = n?.props.aliases
    const ext = f.path.includes('.') ? f.path.slice(f.path.lastIndexOf('.') + 1) : ''
    const fileLabel = kind === 'note' ? displayName(f.path) : f.path.split('/').pop()!
    const label = kind === 'note' && n ? noteDisplayTitle(f.path, n.text, titleMode, n.props.title) : fileLabel
    const baseDetail = kind === 'note' ? (f.path.includes('/') || label !== fileLabel ? f.path.replace(/\.md$/, '') : undefined) : f.path.includes('/') ? f.path : ext.toUpperCase()
    items.push({
      id: f.id,
      label,
      detail: baseDetail,
      aliases: a ? (Array.isArray(a) ? a : [a]).map(String) : undefined,
      demoted: vault.isExcluded(f.path),
    })
  }
  if (opts.unresolved) {
    const seen = new Set<string>()
    for (const n of notes) {
      if (vault.isExcluded(n.path)) continue
      for (const t of linkTargets(n.text)) {
        const key = t.toLowerCase()
        if (seen.has(key) || resolveLink(t, all, n.path)) continue
        seen.add(key)
        items.push({ id: `unresolved:${t}`, label: t.split('/').pop()!, detail: tx('Несуществующая заметка'), demoted: true })
      }
    }
  }
  return items
}

/** Modal list with fuzzy filtering: the quick switcher (Ctrl+O) and the command palette (Ctrl+P). */
export function Palette({ placeholder, items, onPick, onCreate, onClose, recentKey, pinKey }: Props) {
  useBackHandler(true, () => (onClose(), true))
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
    void list.current?.children[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const pick = (item: PaletteItem | undefined, inNewTab = false, split = false) => {
    if (!item) return
    if (recentKey && !item.id.startsWith('unresolved:')) rememberRecent(recentKey, item.id)
    onClose()
    onPick(item, inNewTab, split)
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
        <div className="palette-input-row">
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
              } else if (e.key === 'Enter') pick(shown[selected]?.item, (e.ctrlKey || e.metaKey) && !e.altKey, (e.ctrlKey || e.metaKey) && e.altKey)
              else return
              e.preventDefault()
            }}
          />
          <button type="button" className="icon-btn palette-close" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={onClose}>
            <Icon icon={X} size={18} />
          </button>
        </div>
        <ul ref={list}>
          {shown.map(({ item, alias }, i) => (
            <li
              key={item.id}
              className={[i === selected && 'selected', item.demoted && 'demoted'].filter(Boolean).join(' ') || undefined}
              onMouseMove={() => setSelected(i)}
              onClick={(e) => pick(item, (e.ctrlKey || e.metaKey) && !e.altKey, (e.ctrlKey || e.metaKey) && e.altKey)}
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
          {onCreate && query.trim() && (
            <li className="palette-create" onClick={() => (onClose(), onCreate(query.trim()))}>
              <Icon icon={Plus} size={15} />
              <span>{tx('Создать «{0}»', query.trim())}</span>
            </li>
          )}
          {!shown.length && !query.trim() && <li className="muted">{onCreate ? tx('Ничего не найдено. Shift+Enter — создать заметку') : tx('Ничего не найдено')}</li>}
          {!shown.length && query.trim() && !onCreate && <li className="muted">{tx('Ничего не найдено')}</li>}
        </ul>
        {onCreate && <div className="palette-hint muted">{tx("↵ открыть · Ctrl+↵ новая вкладка · Ctrl+Alt+↵ справа · Shift+↵ создать · Esc закрыть")}</div>}
      </div>
    </div>
  )
}
