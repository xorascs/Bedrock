import type { ReactNode } from 'react'
import { displayName, linkingLines, linkMention, linkTargets, mentionLines, resolveLink } from './links'
import { noteAliases } from './properties'
import { RotateCcw, X } from 'lucide'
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
            {t.path.includes('/') ? `${t.path.slice(0, t.path.lastIndexOf('/'))} · ` : ''}
            {t.by}, {new Date(t.deletedAt).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </span>
          <span className="trash-actions">
            <button className="row-action" title={tx("Восстановить у всех")} aria-label={tx("Восстановить")} onClick={() => onOpen(vault.restoreFromTrash(t.id))}>
              <Icon icon={RotateCcw} size={14} />
            </button>
            <button
              className="row-action"
              title={tx("Убрать из корзины насовсем")}
              aria-label={tx("Удалить навсегда")}
              onClick={() =>
                void confirmDialog({
                  title: tx('Удалить навсегда?'),
                  message: tx("Убрать «{0}» из корзины? Восстановить его потом будет нельзя.", t.path),
                  confirmLabel: tx('Удалить навсегда'),
                  danger: true,
                }).then((ok) => ok && vault.trash.delete(t.id))
              }
            >
              <Icon icon={X} size={14} />
            </button>
          </span>
        </div>
      ))}
    </div>
  )
}

// ---------- right sidebar: backlinks, outgoing links ----------

export function Backlinks({ vault, id, onOpen }: { vault: Vault; id: string; onOpen: (id: string, line?: number) => void }) {
  const notes = vault.notesWithText()
  const self = notes.find((n) => n.id === id)
  if (!self) return null
  const name = displayName(self.path)
  const others = notes.filter((n) => n.id !== id)
  const linked = others.map((n) => ({ n, lines: linkingLines(n.text, id, notes) })).filter((x) => x.lines.length)
  const aliases = noteAliases(vault.text(id))
  const unlinked = others.map((n) => ({ n, lines: mentionLines(n.text, [name, ...aliases]) })).filter((x) => x.lines.length)
  const show = (list: typeof linked, link?: boolean) =>
    list.map(({ n, lines }) => (
      <div key={n.id} className="result">
        <div className="result-title" onClick={() => onOpen(n.id)}>{n.path.replace(/\.md$/, '')}</div>
        {lines.map((i) => (
          <div key={i} className="result-line" onClick={() => onOpen(n.id, i)}>
            {n.text.split('\n')[i].trim()}
            {link && (
              <button className="link-mention" onClick={(e) => (e.stopPropagation(), vault.editLine(n.id, i, (l) => linkMention(l, name, aliases)))}>
               {tx("Связать")}
              </button>
            )}
          </div>
        ))}
      </div>
    ))
  return (
    <div className="panel">
      <Section title={tx("Ссылки на заметку: {0}", linked.length)}>{linked.length ? show(linked) : <div className="muted">{tx("Нет обратных ссылок")}</div>}</Section>
      <Section title={tx("Упоминания без ссылки: {0}", unlinked.length)}>{unlinked.length ? show(unlinked, true) : <div className="muted">{tx("Нет упоминаний")}</div>}</Section>
    </div>
  )
}

export function OutgoingLinks({ vault, id, onOpenTarget }: { vault: Vault; id: string; onOpenTarget: (target: string) => void }) {
  const notes = vault.list()
  const targets = [...new Set(linkTargets(vault.text(id)))]
  return (
    <div className="panel">
      {!targets.length && <div className="muted">{tx("Нет исходящих ссылок")}</div>}
      {targets.map((t) => {
        const hit = resolveLink(t, notes)
        return (
          <div key={t} className={`result-title${hit ? '' : ' unresolved'}`} title={hit ? hit.path : tx('Заметки нет — клик создаст её')} onClick={() => onOpenTarget(t)}>
            {hit ? hit.path.replace(/\.md$/, '') : t}
          </div>
        )
      })}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="panel-section" open>
      <summary>{title}</summary>
      {children}
    </details>
  )
}
