import { Code, GripVertical, ListFilter, X } from 'lucide'
import { useMemo, useRef, useState } from 'react'
import { Icon } from '../Icon'
import type { Filter } from './base'
import { appendTo, buildCond, type Cond, FILE_OPS, type FNode, fromTree, type Group, type Mode, moveWithin, NO_VALUE, type Op, OPS, parseCond, type Path, removeAt, toTree, updateAt } from './filters'
import { tx } from '../i18n.ts'

type Props = { value: Filter | undefined; onChange: (f: Filter | undefined) => void; available: string[]; label: (c: string) => string }

const MODES: Record<Mode, string> = { and: tx('Все условия'), or: tx('Любое из условий'), not: tx('Ни одно из условий') }
const DRAG = 'application/x-bedrock-filter'

/** Obsidian's filter panel: All / Any / None-of groups, nested, each condition as property + operator + value or as code. */
export function FilterEditor({ value, onChange, available, label }: Props) {
  const root = useMemo(() => toTree(value), [value])
  const set = (next: Group) => onChange(fromTree(next))
  return <GroupEditor group={root} path={[]} root={root} set={set} available={available} label={label} />
}

type GroupProps = { group: Group; path: Path; root: Group; set: (g: Group) => void; available: string[]; label: (c: string) => string; onRemove?: () => void }

function GroupEditor({ group, path, root, set, available, label, onRemove }: GroupProps) {
  const rows = useRef<(HTMLDivElement | null)[]>([])
  const [over, setOver] = useState<number | null>(null)
  const pathKey = JSON.stringify(path)

  const dropIndex = (e: React.DragEvent, i: number) => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY > r.top + r.height / 2 ? i + 1 : i
  }
  const onDrop = (e: React.DragEvent, i: number) => {
    const raw = e.dataTransfer.getData(DRAG)
    if (!raw) return
    const from = JSON.parse(raw) as { group: string; index: number }
    if (from.group !== pathKey) return // reordering stays inside one group
    e.preventDefault()
    e.stopPropagation()
    setOver(null)
    set(moveWithin(root, path, from.index, dropIndex(e, i)))
  }

  return (
    <div className="bf-group">
      <div className="bf-head">
        <select value={group.mode} onChange={(e) => set(updateAt(root, path, (g) => ({ ...g, mode: e.target.value as Mode }) as FNode))}>
          {(Object.keys(MODES) as Mode[]).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}
        </select>
        {onRemove && <button className="icon-btn" title={tx("Убрать группу")} aria-label={tx("Убрать группу")} onClick={onRemove}><Icon icon={X} size={13} /></button>}
      </div>
      {group.items.map((item, i) => (
        <div
          key={`${i}:${item.kind === 'cond' ? item.src : 'group'}`}
          ref={(el) => void (rows.current[i] = el)}
          className={`bf-item${over === i ? ' bf-over' : ''}`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(DRAG)) return
            e.preventDefault()
            e.stopPropagation()
            setOver(i)
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => onDrop(e, i)}
        >
          <span
            className="bf-grip"
            draggable
            title={tx("Перетащите, чтобы поменять порядок")}
            onDragStart={(e) => {
              e.stopPropagation()
              e.dataTransfer.setData(DRAG, JSON.stringify({ group: pathKey, index: i }))
              if (rows.current[i]) e.dataTransfer.setDragImage(rows.current[i]!, 8, 8)
            }}
          >
            <Icon icon={GripVertical} size={13} />
          </span>
          {item.kind === 'group' ? (
            <GroupEditor group={item} path={[...path, i]} root={root} set={set} available={available} label={label} onRemove={() => set(removeAt(root, [...path, i]))} />
          ) : (
            <CondEditor
              src={item.src}
              available={available}
              label={label}
              onChange={(src) => set(src ? updateAt(root, [...path, i], () => ({ kind: 'cond', src })) : removeAt(root, [...path, i]))}
              onRemove={() => set(removeAt(root, [...path, i]))}
            />
          )}
        </div>
      ))}
      <div className="bf-add">
        <button className="base-link-btn" onClick={() => set(appendTo(root, path, { kind: 'cond', src: 'file.name.contains("")' }))}>{tx("+ Условие")}</button>
        <button className="base-link-btn" onClick={() => set(appendTo(root, path, { kind: 'group', mode: 'and', items: [] }))}>{tx("+ Группа условий")}</button>
      </div>
    </div>
  )
}

function CondEditor({ src, available, label, onChange, onRemove }: { src: string; available: string[]; label: (c: string) => string; onChange: (src: string) => void; onRemove: () => void }) {
  const parsed = parseCond(src)
  const [code, setCode] = useState(!parsed)
  const commit = (c: Cond) => {
    const next = buildCond(c)
    if (next !== src) onChange(next)
  }
  const same = (a: string, b: string) => a.replace(/^note\./, '') === b.replace(/^note\./, '')

  if (code || !parsed) {
    return (
      <span className="bf-cond">
        <input className="base-expr" defaultValue={src} placeholder='status == "done"' onBlur={(e) => e.target.value.trim() !== src && onChange(e.target.value.trim())} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} dir="auto" />
        <button className="icon-btn" disabled={!parsed} title={parsed ? tx('Свойство, условие и значение') : tx('Это выражение можно править только как код')} aria-label={tx("Конструктор")} onClick={() => setCode(false)}><Icon icon={ListFilter} size={13} /></button>
        <button className="icon-btn" title={tx("Убрать")} aria-label={tx("Убрать")} onClick={onRemove}><Icon icon={X} size={13} /></button>
      </span>
    )
  }

  const fileOp = FILE_OPS.has(parsed.op)
  const current = available.find((c) => same(c, parsed.property))
  return (
    <span className="bf-cond">
      {!fileOp && (
        <select value={current ?? parsed.property} onChange={(e) => commit({ ...parsed, property: e.target.value })}>
          {!current && <option value={parsed.property}>{parsed.property}</option>}
          {available.map((c) => <option key={c} value={c}>{label(c)}</option>)}
        </select>
      )}
      <select
        value={parsed.op}
        onChange={(e) => {
          const op = e.target.value as Op
          commit({ ...parsed, op, property: FILE_OPS.has(op) ? 'file' : fileOp ? 'file.name' : parsed.property })
        }}
      >
        {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {!NO_VALUE.has(parsed.op) && (
        <input className="bf-value" defaultValue={parsed.value} placeholder={tx("значение")} dir="auto" onBlur={(e) => commit({ ...parsed, value: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      )}
      <button className="icon-btn" title={tx("Режим кода")} aria-label={tx("Режим кода")} onClick={() => setCode(true)}><Icon icon={Code} size={13} /></button>
      <button className="icon-btn" title={tx("Убрать")} aria-label={tx("Убрать")} onClick={onRemove}><Icon icon={X} size={13} /></button>
    </span>
  )
}
