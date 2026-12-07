import { ChevronLeft, ChevronRight, Plus } from 'lucide'
import { useMemo, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { LOCALE, tx } from '../i18n.ts'
import { monthGrid, normalize, type Row, toCalendarDay } from './base'
import { display, FileRef } from './expr'

type Props = {
  rows: Row[]
  dateProperty: string
  columns: string[]
  openPath: (path: string) => void
  onNew?: (date: string) => void
  onReschedule?: (path: string, date: string) => void
}

const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Monthly calendar view for a Base: notes placed by `dateProperty`, click to open, `+` to create, drag to reschedule. */
export function CalendarView({ rows, dateProperty, openPath, onNew, onReschedule }: Props) {
  const now = new Date()
  const [cursor, setCursor] = useState<{ year: number; month: number }>({ year: now.getFullYear(), month: now.getMonth() })
  const [overDate, setOverDate] = useState<string | null>(null)
  const dragging = useRef<string | null>(null)
  const dateCol = normalize(dateProperty)
  const editable = dateCol.startsWith('note.')

  const { byDate, undated } = useMemo(() => {
    const map = new Map<string, Row[]>()
    const miss: Row[] = []
    for (const r of rows) {
      const day = toCalendarDay(r.values[dateCol])
      if (!day) {
        miss.push(r)
        continue
      }
      const list = map.get(day)
      if (list) list.push(r)
      else map.set(day, [r])
    }
    return { byDate: map, undated: miss }
  }, [rows, dateCol])

  const cells = useMemo(() => monthGrid(cursor.year, cursor.month), [cursor.year, cursor.month])
  const today = todayIso()
  const weekdays = LOCALE.startsWith('en') ? WEEKDAYS_EN : WEEKDAYS_RU
  const monthLabel = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.month, 1))

  const stepMonth = (delta: number) =>
    setCursor((c) => {
      const d = new Date(c.year, c.month + delta, 1)
      return { year: d.getFullYear(), month: d.getMonth() }
    })

  return (
    <div className="bc-cal">
      <div className="bc-head">
        <span className="bc-title">{monthLabel[0].toUpperCase() + monthLabel.slice(1)}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn" title={tx('Предыдущий месяц')} aria-label={tx('Предыдущий месяц')} onClick={() => stepMonth(-1)}>
          <Icon icon={ChevronLeft} size={15} />
        </button>
        <button type="button" className="bc-today-btn" onClick={() => setCursor({ year: now.getFullYear(), month: now.getMonth() })}>
          {tx('Сегодня')}
        </button>
        <button type="button" className="icon-btn" title={tx('Следующий месяц')} aria-label={tx('Следующий месяц')} onClick={() => stepMonth(1)}>
          <Icon icon={ChevronRight} size={15} />
        </button>
      </div>
      <div className="bc-weekdays">
        {weekdays.map((w) => (
          <div key={w} className="bc-weekday">{w}</div>
        ))}
      </div>
      <div className="bc-grid">
        {cells.map((cell) => {
          const items = byDate.get(cell.date) ?? []
          const isToday = cell.date === today
          return (
            <div
              key={cell.date}
              data-date={cell.date}
              className={`bc-cell${cell.inMonth ? '' : ' is-out'}${isToday ? ' is-today' : ''}${overDate === cell.date ? ' is-drop' : ''}`}
              onDragOver={(e) => {
                if (!editable || !dragging.current || !onReschedule) return
                e.preventDefault()
                setOverDate(cell.date)
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOverDate((d) => (d === cell.date ? null : d))}
              onDrop={(e) => {
                const p = dragging.current
                if (!editable || !p || !onReschedule) return
                e.preventDefault()
                setOverDate(null)
                dragging.current = null
                onReschedule(p, cell.date)
              }}
            >
              <div className="bc-cell-head">
                <span className="bc-day">{cell.day}</span>
                {editable && onNew && (
                  <button
                    type="button"
                    className="icon-btn bc-add"
                    title={tx('Новая заметка на {0}', cell.date)}
                    aria-label={tx('Новая заметка на {0}', cell.date)}
                    onClick={() => onNew(cell.date)}
                  >
                    <Icon icon={Plus} size={12} />
                  </button>
                )}
              </div>
              <div className="bc-events">
                {items.map((r) => (
                  <a
                    key={r.file.path}
                    className="bc-event"
                    title={r.file.path}
                    draggable={editable && !!onReschedule && r.file.path.endsWith('.md')}
                    onDragStart={(e) => {
                      dragging.current = r.file.path
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragEnd={() => {
                      dragging.current = null
                      setOverDate(null)
                    }}
                    onClick={() => openPath(r.file.path)}
                    dir="auto"
                  >
                    {display(new FileRef(r.file))}
                  </a>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      {undated.length > 0 && (
        <details className="bc-undated">
          <summary className="muted">{tx('Без даты: {0}', undated.length)}</summary>
          <div className="bc-undated-list">
            {undated.map((r) => (
              <a key={r.file.path} className="bc-event" onClick={() => openPath(r.file.path)} dir="auto">
                {display(new FileRef(r.file))}
              </a>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
