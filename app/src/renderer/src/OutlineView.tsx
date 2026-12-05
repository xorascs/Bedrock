// Outline of the note: headings, click to jump, drag a heading to move its whole section (a normal shared edit).
import { useState } from 'react'
import { headings } from './links'
import { moveSection } from './outline'
import type { Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

type Drop = { line: number; where: 'before' | 'after' }

export function OutlineView({ vault, id, onJump }: { vault: Vault; id: string; onJump: (line: number, index: number) => void }) {
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<Drop | null>(null)
  const text = vault.text(id)
  const list = headings(text)
  if (!list.length) return <div className="panel muted">{tx("Заголовков нет")}</div>
  const top = Math.min(...list.map((h) => h.level))
  const end = () => {
    setDragging(null)
    setOver(null)
  }
  return (
    <div className="panel">
      {list.map((h, i) => (
        <div
          key={`${h.line}:${h.text}`}
          className={['outline-item', dragging === h.line && 'dragging', over?.line === h.line && `drop-${over.where}`].filter(Boolean).join(' ')}
          style={{ paddingLeft: (h.level - top) * 14 + 6 }}
          draggable
          onClick={() => onJump(h.line, i)}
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
          {h.text}
        </div>
      ))}
    </div>
  )
}
