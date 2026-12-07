// Outline of the note: headings, click to jump, drag to move a section, and rename heading with automatic vault-wide relinking.
import { Pencil, X } from 'lucide'
import { type FormEvent, useState } from 'react'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { headings } from './links'
import { notify } from './notice'
import { moveSection } from './outline'
import type { Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

type Drop = { line: number; where: 'before' | 'after' }

function reportRename(res: { updatedFiles: number; updatedLinks: number } | null) {
  if (!res) return
  notify(
    res.updatedLinks > 0 ? tx('Заголовок переименован (обновлено ссылок: {0})', res.updatedLinks) : tx('Заголовок переименован'),
    'info',
  )
}

export function OutlineView({ vault, id, onJump }: { vault: Vault; id: string; onJump: (line: number, index: number) => void }) {
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<Drop | null>(null)
  const [editing, setEditing] = useState<{ line: number; value: string } | null>(null)
  const text = vault.text(id)
  const list = headings(text)
  const canEdit = !vault.client.readOnly
  if (!list.length) return <div className="panel muted">{tx("Заголовков нет")}</div>
  const top = Math.min(...list.map((h) => h.level))
  const end = () => {
    setDragging(null)
    setOver(null)
  }
  const commitRename = () => {
    if (!editing) return
    const { line, value } = editing
    setEditing(null)
    if (!canEdit) return
    reportRename(vault.renameHeading(id, line, value))
  }
  return (
    <div className="panel">
      {list.map((h, i) => {
        const isEditing = editing?.line === h.line
        return (
          <div
            key={`${h.line}:${h.text}`}
            className={['outline-item', dragging === h.line && 'dragging', over?.line === h.line && `drop-${over.where}`].filter(Boolean).join(' ')}
            style={{ paddingLeft: (h.level - top) * 14 + 6 }}
            draggable={!isEditing}
            onClick={() => !isEditing && onJump(h.line, i)}
            onContextMenu={(e) => {
              if (!canEdit) return
              showContextMenu(e, [
                { label: tx('Переименовать заголовок (обновить ссылки)'), icon: Pencil, run: () => setEditing({ line: h.line, value: h.text }) },
              ])
            }}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', h.text)
              setDragging(h.line)
            }}
            onDragOver={(e) => {
              if (dragging === null) return
              e.preventDefault()
              const box = e.currentTarget.getBoundingClientRect()
              setOver({ line: h.line, where: e.clientY < box.top + box.height / 2 ? 'before' : 'after' })
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault()
              if (dragging !== null && over) {
                const current = vault.text(id) // a colleague may have edited since the drag started
                const next = moveSection(current, dragging, over.line, over.where)
                if (next !== current) vault.replaceText(id, next)
              }
              end()
            }}
            onDragEnd={end}
          >
            {isEditing ? (
              <input
                className="outline-rename"
                autoFocus
                value={editing.value}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setEditing({ line: h.line, value: e.target.value })}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.preventDefault(), commitRename())
                  if (e.key === 'Escape') (e.preventDefault(), setEditing(null))
                }}
              />
            ) : (
              <>
                <span className="outline-label">{h.text}</span>
                {canEdit && (
                  <button
                    type="button"
                    className="icon-btn row-action"
                    title={tx('Переименовать заголовок (обновить ссылки)')}
                    aria-label={tx('Переименовать заголовок')}
                    onClick={(e) => (e.stopPropagation(), setEditing({ line: h.line, value: h.text }))}
                  >
                    <Icon icon={Pencil} size={12} />
                  </button>
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** Modal dialog for Command Palette: picks a heading in the current note and renames it + relinks all `[[Note#Heading]]` references. */
export function RenameHeadingDialog({
  vault,
  id,
  initialLine,
  onClose,
}: {
  vault: Vault
  id: string
  initialLine?: number
  onClose: () => void
}) {
  const list = headings(vault.text(id))
  const initial = list.find((h) => h.line === initialLine) ?? list[0]
  const [line, setLine] = useState(initial?.line ?? -1)
  const [value, setValue] = useState(initial?.text ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (line < 0 || !value.trim()) return
    const res = vault.renameHeading(id, line, value)
    reportRename(res)
    onClose()
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={submit}>
        <div className="modal-head">
          <h2>{tx('Переименовать заголовок')}</h2>
          <button type="button" onClick={onClose} title={tx('Закрыть')} aria-label={tx('Закрыть')}><Icon icon={X} /></button>
        </div>
        {list.length === 0 ? (
          <p className="muted">{tx('В заметке нет заголовков')}</p>
        ) : (
          <>
            <label className="field">
              <span>{tx('Заголовок')}</span>
              <select
                value={line}
                onChange={(e) => {
                  const nextLine = Number(e.target.value)
                  setLine(nextLine)
                  setValue(list.find((h) => h.line === nextLine)?.text ?? '')
                }}
              >
                {list.map((h) => (
                  <option key={h.line} value={h.line}>
                    {'#'.repeat(h.level)} {h.text}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{tx('Новое название заголовка')}</span>
              <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
            <p className="muted">{tx('Ссылки [[Заметка#Заголовок]], ![[…#Заголовок]] и [[#Заголовок]] обновятся по всему хранилищу.')}</p>
            <div className="row-actions">
              <button type="button" onClick={onClose}>{tx('Отмена')}</button>
              <button className="btn-primary" type="submit" disabled={!value.trim()}>{tx('Переименовать')}</button>
            </div>
          </>
        )}
      </form>
    </div>
  )
}
