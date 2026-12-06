import { ChevronDown, ChevronRight, EyeOff, Plus } from 'lucide'
import { type ReactNode, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { groupId, orderRows, type Row } from './base'
import { tx } from '../i18n.ts'

type Column = { key: unknown; rows: Row[] }
type Props = {
  columns: Column[]
  cardOrder?: Record<string, string[]>
  head: (key: unknown) => ReactNode
  card: (row: Row) => ReactNode
  /** `path` dropped into column `to` before position `index` of `shown` (that column's cards as displayed). */
  onMove: (path: string, from: string, to: string, index: number, shown: string[], sample?: Row) => void
  onHide?: (key: string) => void
  onAddColumn?: (name: string) => void
  /** Folded columns (narrow strips) and the toggle. */
  collapsed?: Set<string>
  onToggle?: (key: string) => void
  /** Column `key` dragged before column `before` (null: to the end). */
  onMoveColumn?: (key: string, before: string | null) => void
  /** A new note in this column. */
  onNew?: (key: string, sample?: Row) => void
}

/** Columns by the groupBy property; cards are dragged between columns (sets the property) and within one (saved order). */
export function Kanban({ columns, cardOrder, head, card, onMove, onHide, onAddColumn, collapsed, onToggle, onMoveColumn, onNew }: Props) {
  const dragging = useRef<{ path: string; from: string } | null>(null)
  const draggingCol = useRef<string | null>(null)
  const [overCol, setOverCol] = useState<string | null>(null)
  const [over, setOver] = useState<{ col: string; index: number } | null>(null)

  const indexAt = (body: HTMLElement, y: number) => {
    const cards = [...body.querySelectorAll<HTMLElement>(':scope > .bk-card')]
    const i = cards.findIndex((c) => {
      const r = c.getBoundingClientRect()
      return y < r.top + r.height / 2
    })
    return i < 0 ? cards.length : i
  }

  return (
    <div className="bk-board">
      {columns.map((c) => {
        const id = groupId(c.key)
        const rows = orderRows(c.rows, cardOrder?.[id])
        const folded = collapsed?.has(id)
        return (
          <div
            key={id}
            className={`bk-column${folded ? ' is-folded' : ''}${overCol === id ? ' bk-col-drop' : ''}`}
            onDragOver={(e) => {
              if (draggingCol.current === null || draggingCol.current === id) return
              e.preventDefault()
              setOverCol(id)
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOverCol(null)}
            onDrop={(e) => {
              const from = draggingCol.current
              if (from === null) return
              e.preventDefault()
              setOverCol(null)
              if (from !== id) onMoveColumn?.(from, id)
            }}
          >
            <div
              className="bk-head"
              draggable={!!onMoveColumn}
              onDragStart={(e) => {
                draggingCol.current = id
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragEnd={() => {
                draggingCol.current = null
                setOverCol(null)
              }}
            >
              {onToggle && (
                <button className="icon-btn" title={folded ? tx('Развернуть') : tx('Свернуть')} aria-label={folded ? tx('Развернуть') : tx('Свернуть')} onClick={() => onToggle(id)}>
                  <Icon icon={folded ? ChevronRight : ChevronDown} size={13} />
                </button>
              )}
              {head(c.key)}
              <span className="base-count muted">{rows.length}</span>
              {!folded && <span className="spacer" />}
              {!folded && onNew && <button className="icon-btn" title={tx("Новая заметка в колонке")} aria-label={tx("Новая заметка в колонке")} onClick={() => onNew(id, c.rows[0])}><Icon icon={Plus} size={13} /></button>}
              {!folded && onHide && <button className="icon-btn" title={tx("Скрыть колонку")} aria-label={tx("Скрыть колонку")} onClick={() => onHide(id)}><Icon icon={EyeOff} size={13} /></button>}
            </div>
            {!folded && (
            <div
              className="bk-body"
              onDragOver={(e) => {
                if (!dragging.current) return
                e.preventDefault()
                setOver({ col: id, index: indexAt(e.currentTarget, e.clientY) })
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={(e) => {
                const d = dragging.current
                if (!d) return
                e.preventDefault()
                setOver(null)
                onMove(d.path, d.from, id, indexAt(e.currentTarget, e.clientY), rows.map((r) => r.file.path), c.rows[0])
              }}
            >
              {rows.map((r, i) => (
                <div
                  key={r.file.path}
                  className={`bk-card base-card${over?.col === id && over.index === i ? ' bk-drop-before' : ''}`}
                  draggable
                  onDragStart={(e) => {
                    dragging.current = { path: r.file.path, from: id }
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => {
                    dragging.current = null
                    setOver(null)
                  }}
                >
                  {card(r)}
                </div>
              ))}
              {over?.col === id && over.index === rows.length && <div className="bk-drop-end" />}
            </div>
            )}
          </div>
        )
      })}
      {onAddColumn && <AddColumn onAdd={onAddColumn} />}
    </div>
  )
}

function AddColumn({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState('')
  return (
    <div className="bk-column bk-new">
      <input
        placeholder={tx("+ Колонка")}
        value={name}
        dir="auto"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && name.trim()) {
            onAdd(name.trim())
            setName('')
          }
        }}
      />
    </div>
  )
}
