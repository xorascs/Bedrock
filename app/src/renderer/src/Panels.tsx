import { type ReactNode, useMemo, useState } from 'react'
import { displayName, linkingLines, linkMention, linkTargets, mentionLines, resolveLink } from './links'
import { noteAliases } from './properties'
import { MarkdownSnippet } from './SearchView'
import { ArrowUpDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, RotateCcw, TextQuote, X } from 'lucide'
import { confirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import type { Vault } from './vault'
import { LOCALE, tx } from './i18n.ts'

// The file tree and bookmarks live in Explorer.tsx and Bookmarks.tsx; re-exported for existing imports.
export { Avatars, DRAG, DRAG_ITEMS, FileTree } from './Explorer'
export { BookmarksPanel } from './Bookmarks'

// ---------- trash ----------

/** Files deleted by anyone in the team, with who and when; restoring brings them back for everyone. */
export function TrashPanel({ vault, onOpen }: { vault: Vault; onOpen: (id: string) => void }) {
  const items = vault.trashed()
  return (
    <div className="panel">
      {!items.length && <div className="muted">{tx("Корзина пуста. Удалённые файлы хранятся здесь 30 дней.")}</div>}
      {items.map((t) => (
        <div key={t.id} className="trash-row" title={t.path}>
          <span className="trash-name">{displayName(t.path)}</span>
          <span className="muted trash-meta">
            {t.by} · {new Date(t.deletedAt).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </span>
          <span className="trash-actions">
            <button title={tx("Восстановить")} aria-label={tx("Восстановить")} className="icon-btn" onClick={() => onOpen(vault.restoreFromTrash(t.id))}>
              <Icon icon={RotateCcw} size={14} />
            </button>
            <button
              title={tx("Удалить из корзины навсегда")}
              aria-label={tx("Удалить навсегда")}
              className="icon-btn"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: tx('Удалить навсегда?'),
                    message: tx("Удалить «{0}» из корзины навсегда?", displayName(t.path)),
                    confirmLabel: tx('Удалить навсегда'),
                    danger: true,
                  })
                ) {
                  vault.trash.delete(t.id)
                }
              }}
            >
              <Icon icon={X} size={14} />
            </button>
          </span>
        </div>
      ))}
    </div>
  )
}

// ---------- right sidebar (and optional note footer): backlinks, outgoing links ----------

export function Backlinks({ vault, id, onOpen, compact }: { vault: Vault; id: string; onOpen: (id: string, line?: number) => void; compact?: boolean }) {
  const [filter, setFilter] = useState('')
  const [sortDesc, setSortDesc] = useState(false)
  const [moreContext, setMoreContext] = useState(false)
  const [allCollapsed, setAllCollapsed] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const notes = vault.notesWithText()
  const self = notes.find((n) => n.id === id)
  if (!self) return null
  const name = displayName(self.path)
  const q = filter.trim().toLowerCase()
  const filterHighlight = useMemo(() => {
    if (!q) return undefined
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    return (s: string) => {
      const out: { text: string; hit: boolean }[] = []
      let at = 0
      re.lastIndex = 0
      for (let m = re.exec(s); m && m[0].length; m = re.exec(s)) {
        if (m.index > at) out.push({ text: s.slice(at, m.index), hit: false })
        out.push({ text: m[0], hit: true })
        at = m.index + m[0].length
      }
      if (at < s.length || !out.length) out.push({ text: s.slice(at), hit: false })
      return out
    }
  }, [q])
  const others = notes
    .filter((n) => n.id !== id && !vault.isExcluded(n.path))
    .sort((a, b) => (sortDesc ? b.path.localeCompare(a.path) : a.path.localeCompare(b.path)))

  const byFilter = (n: (typeof notes)[number], lines: number[]) => {
    if (!q) return lines
    if (n.path.toLowerCase().includes(q)) return lines
    const allLines = n.text.split('\n')
    return lines.filter((i) => (allLines[i] ?? '').toLowerCase().includes(q))
  }

  const linked = others
    .map((n) => ({ n, lines: byFilter(n, linkingLines(n.text, id, notes)) }))
    .filter((x) => x.lines.length)
  const aliases = noteAliases(vault.text(id))
  const unlinked = others
    .map((n) => ({ n, lines: byFilter(n, mentionLines(n.text, [name, ...aliases])) }))
    .filter((x) => x.lines.length)

  const isClosed = (key: string) => allCollapsed !== collapsed.has(key)
  const toggle = (key: string) => {
    const next = new Set(collapsed)
    if (!next.delete(key)) next.add(key)
    setCollapsed(next)
  }

  const linkOne = (noteId: string, notePath: string, line: number) =>
    vault.editLine(noteId, line, (l) => linkMention(l, name, aliases, (found) => vault.linkTo(self.path, notePath, found === name ? '' : found)))

  const show = (list: typeof linked, link?: boolean) =>
    list.map(({ n, lines }) => {
      const key = `${link ? 'u' : 'l'}:${n.id}`
      const closed = isClosed(key)
      const allLines = n.text.split('\n')
      return (
        <div key={n.id} className="result">
          <div className="result-head">
            <span className={`result-toggle${closed ? '' : ' open'}`} onClick={() => toggle(key)}>
              <Icon icon={ChevronRight} size={13} />
            </span>
            <div className="result-title" onClick={() => onOpen(n.id)}>{n.path.replace(/\.md$/, '')}</div>
            <span className="count">{lines.length}</span>
            {link && (
              <button
                className="link-mention"
                title={tx('Связать все упоминания в этой заметке')}
                onClick={(e) => (e.stopPropagation(), lines.forEach((i) => linkOne(n.id, n.path, i)))}
              >
                {tx('Все')}
              </button>
            )}
          </div>
          {!closed &&
            lines.map((i) => {
              const snippet = moreContext ? allLines.slice(Math.max(0, i - 1), Math.min(allLines.length, i + 2)).join('\n').trim() : (allLines[i] ?? '').trim()
              return (
                <div key={i} className={`result-line${moreContext ? ' context' : ''}${link ? ' has-action' : ''}`} onClick={() => onOpen(n.id, i)}>
                  <MarkdownSnippet text={snippet} highlight={filterHighlight} />
                  {link && (
                    <button className="link-mention" onClick={(e) => (e.stopPropagation(), linkOne(n.id, n.path, i))}>
                      {tx("Связать")}
                    </button>
                  )}
                </div>
              )
            })}
        </div>
      )
    })

  return (
    <div className={compact ? 'doc-backlinks' : 'panel'}>
      <div className="search-tools">
        <input className="panel-search compact-search" placeholder={tx('Фильтр…')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="icon-btn" title={sortDesc ? tx('Я → А') : tx('А → Я')} onClick={() => setSortDesc(!sortDesc)}>
          <Icon icon={ArrowUpDown} size={14} />
        </button>
        <button className={`icon-btn${allCollapsed ? ' is-on' : ''}`} title={allCollapsed ? tx('Развернуть') : tx('Свернуть')} onClick={() => (setAllCollapsed(!allCollapsed), setCollapsed(new Set()))}>
          <Icon icon={allCollapsed ? ChevronsUpDown : ChevronsDownUp} size={14} />
        </button>
        <button className={`icon-btn${moreContext ? ' is-on' : ''}`} title={tx('Больше контекста')} onClick={() => setMoreContext(!moreContext)}>
          <Icon icon={TextQuote} size={14} />
        </button>
      </div>
      <Section title={tx("Ссылки на заметку: {0}", linked.length)}>{linked.length ? show(linked) : <div className="muted">{tx("Нет обратных ссылок")}</div>}</Section>
      <Section title={tx("Упоминания без ссылки: {0}", unlinked.length)}>{unlinked.length ? show(unlinked, true) : <div className="muted">{tx("Нет упоминаний")}</div>}</Section>
    </div>
  )
}

export function OutgoingLinks({ vault, id, onOpenTarget }: { vault: Vault; id: string; onOpenTarget: (target: string) => void }) {
  const files = vault.allFiles()
  const selfPath = vault.entry(id)?.path ?? ''
  const text = vault.text(id)
  const targets = [...new Set(linkTargets(text))]
  const linkedIds = new Set(targets.map((t) => resolveLink(t, files, selfPath)?.id).filter(Boolean))

  // Unlinked mentions of other notes inside the current note
  const unlinked = vault
    .notesWithText()
    .filter((n) => n.id !== id && !linkedIds.has(n.id) && !vault.isExcluded(n.path))
    .map((n) => {
      const name = displayName(n.path)
      const aliases = noteAliases(n.text)
      return { n, name, aliases, lines: mentionLines(text, [name, ...aliases]) }
    })
    .filter((x) => x.lines.length)

  const lines = text.split('\n')

  return (
    <div className="panel">
      <Section title={tx('Ссылки: {0}', targets.length)}>
        {!targets.length && <div className="muted">{tx("Нет исходящих ссылок")}</div>}
        {targets.map((t) => {
          const hit = resolveLink(t, files, selfPath)
          return (
            <div key={t} className={`result-title${hit ? '' : ' unresolved'}`} title={hit ? hit.path : tx('Заметки нет — клик создаст её')} onClick={() => onOpenTarget(t)}>
              {hit ? hit.path.replace(/\.md$/, '') : t}
            </div>
          )
        })}
      </Section>
      <Section title={tx('Упоминания без ссылки: {0}', unlinked.length)}>
        {!unlinked.length && <div className="muted">{tx('Нет упоминаний')}</div>}
        {unlinked.map(({ n, name, aliases, lines: hitLines }) => (
          <div key={n.id} className="result">
            <div className="result-title" onClick={() => onOpenTarget(n.path)}>{n.path.replace(/\.md$/, '')}</div>
            {hitLines.slice(0, 3).map((i) => (
              <div key={i} className="result-line has-action">
                <MarkdownSnippet text={(lines[i] ?? '').trim()} />
                <button
                  className="link-mention"
                  onClick={(e) => (
                    e.stopPropagation(),
                    vault.editLine(id, i, (l) => linkMention(l, name, aliases, (found) => vault.linkTo(n.path, selfPath, found === name ? '' : found)))
                  )}
                >
                  {tx('Связать')}
                </button>
              </div>
            ))}
          </div>
        ))}
      </Section>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="panel-section" open>
      <summary><Icon icon={ChevronRight} size={13} className="disclosure-chevron" />{title}</summary>
      {children}
    </details>
  )
}
