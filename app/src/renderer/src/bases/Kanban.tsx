import { ChevronDown, ChevronRight, EyeOff, Plus } from 'lucide'
import { type ReactNode, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { groupId, orderRows, type Row, type Swimlane } from './base'
import { tx } from '../i18n.ts'

type Column = { key: unknown; rows: Row[] }
type Props = {
  columns: Column[]
  cardOrder?: Record<string, string[]>
  head: (key: unknown) => ReactNode
  card: (row: Row) => ReactNode
  /** `path` dropped into column `to` (and optional swimlane `toLane`) before position `index` of `shown`. */
  onMove: (
    path: string,
    from: string,
    to: string,
    index: number,
    shown: string[],
    sample?: Row,
    lane?: { from: string; to: string; sample?: Row },
  ) => void
  onHide?: (key: string) => void
  onAddColumn?: (name: string) => void
  /** Folded columns (narrow strips) and the toggle. */
  collapsed?: Set<string>
  onToggle?: (key: string) => void
  /** Column `key` dragged before column `before` (null: to the end). */
  onMoveColumn?: (key: string, before: string | null) => void
  /** A new note in this column (and optional swimlane). */
  onNew?: (key: string, sample?: Row, lane?: { id: string; sample?: Row }) => void
  /** Optional horizontal swimlanes (secondary grouping). */
  swimlanes?: Swimlane[]
  swimlaneHead?: (key: unknown) => ReactNode
}

/** Columns by the groupBy property (optionally sliced horizontally by swimlaneBy); cards drag across columns and swimlanes. */
export function Kanban({
  columns,
  cardOrder,
  head,
  card,
  onMove,
  onHide,
  onAddColumn,
  collapsed,
  onToggle,
  onMoveColumn,
  onNew,
  swimlanes,
  swimlaneHead,
}: Props) {
  const dragging = useRef<{ path: string; from: string; lane?: string } | null>(null)
  const draggingCol = useRef<string | null>(null)
  const [overCol, setOverCol] = useState<string | null>(null)
  const [over, setOver] = useState<{ cell: string; index: number } | null>(null)
  const [foldedLanes, setFoldedLanes] = useState<Set<string>>(() => new Set())

  const indexAt = (body: HTMLElement, y: number) => {
    const cards = [...body.querySelectorAll<HTMLElement>(':scope > .bk-card')]
    const i = cards.findIndex((c) => {
      const r = c.getBoundingClientRect()
      return y < r.top + r.height / 2
    })
    return i < 0 ? cards.length : i
  }

  const toggleLane = (id: string) =>
    setFoldedLanes((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const renderCards = (colId: string, rows: Row[], sample?: Row, lane?: { id: string; sample?: Row }) => {
    const cell = lane ? `${lane.id}\u0000${colId}` : colId
    return (
      <div
        className="bk-body"
        onDragOver={(e) => {
          if (!dragging.current) return
          e.preventDefault()
          setOver({ cell, index: indexAt(e.currentTarget, e.clientY) })
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
        onDrop={(e) => {
          const d = dragging.current
          if (!d) return
          e.preventDefault()
          setOver(null)
          onMove(
            d.path,
            d.from,
            colId,
            indexAt(e.currentTarget, e.clientY),
            rows.map((r) => r.file.path),
            sample,
            lane ? { from: d.lane ?? '', to: lane.id, sample: lane.sample } : undefined,
          )
        }}
      >
        {rows.map((r, i) => (
          <div
            key={r.file.path}
            className={`bk-card base-card${over?.cell === cell && over.index === i ? ' bk-drop-before' : ''}`}
            draggable
            onDragStart={(e) => {
              dragging.current = { path: r.file.path, from: colId, lane: lane?.id }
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
        {over?.cell === cell && over.index === rows.length && <div className="bk-drop-end" />}
      </div>
    )
  }

  if (swimlanes?.length) {
    const colSamples = new Map(columns.map((c) => [groupId(c.key), c.rows[0]]))
    return (
      <div className="bk-lanes">
        <div className="bk-lanes-header">
          {columns.map((c) => {
            const id = groupId(c.key)
            const folded = collapsed?.has(id)
            return (
              <div
                key={id}
                className={`bk-column bk-lane-col-head${folded ? ' is-folded' : ''}${overCol === id ? ' bk-col-drop' : ''}`}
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
                  <span className="base-count muted">{c.rows.length}</span>
                  {!folded && <span className="spacer" />}
                  {!folded && onHide && <button className="icon-btn" title={tx("Скрыть колонку")} aria-label={tx("Скрыть колонку")} onClick={() => onHide(id)}><Icon icon={EyeOff} size={12} /></button>}
                </div>
              </div>
            )
          })}
          {onAddColumn && <AddColumn onAdd={onAddColumn} />}
        </div>
        {swimlanes.map((lane) => {
          const laneFolded = foldedLanes.has(lane.id)
          const laneSample = lane.columns.flatMap((c) => c.rows)[0]
          return (
            <div key={lane.id} className="bk-lane" data-swimlane={lane.id}>
              <div className="bk-lane-head" onClick={() => toggleLane(lane.id)}>
                <button type="button" className="icon-btn" aria-label={laneFolded ? tx('Развернуть') : tx('Свернуть')}>
                  <Icon icon={laneFolded ? ChevronRight : ChevronDown} size={13} />
                </button>
                <span className="bk-lane-title">{swimlaneHead ? swimlaneHead(lane.key) : (lane.id || tx('(без дорожки)'))}</span>
                <span className="base-count muted">{lane.count}</span>
              </div>
              {!laneFolded && (
                <div className="bk-lane-row">
                  {lane.columns.map((c) => {
                    const colId = groupId(c.key)
                    const folded = collapsed?.has(colId)
                    const rows = orderRows(c.rows, cardOrder?.[colId])
                    return (
                      <div key={colId} className={`bk-column bk-lane-cell${folded ? ' is-folded' : ''}`}>
                        {!folded && (
                          <>
                            {renderCards(colId, rows, colSamples.get(colId), { id: lane.id, sample: laneSample })}
                            {onNew && (
                              <button
                                type="button"
                                className="bk-lane-add"
                                title={tx('Новая заметка в колонке')}
                                onClick={() => onNew(colId, colSamples.get(colId), { id: lane.id, sample: laneSample })}
                              >
                                <Icon icon={Plus} size={12} /> {tx('Добавить')}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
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
              {!folded && onHide && <button className="icon-btn" title={tx("Скрыть колонку")} aria-label={tx("Скрыть колонку")} onClick={() => onHide(id)}><Icon icon={EyeOff} size={12} /></button>}
            </div>
            {!folded && renderCards(id, rows, c.rows[0])}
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
