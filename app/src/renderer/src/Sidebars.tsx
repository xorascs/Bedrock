import { ArrowLeftRight, Check, type IconNode, Settings2, SlidersHorizontal, Unplug } from 'lucide'
import { type ReactNode, useState } from 'react'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import type { Sides } from './sideLayout'
import { tx } from './i18n.ts'

export type Panel = { id: string; title: string; icon: IconNode; defaultSide: 'left' | 'right'; render: () => ReactNode }
export type Action = { id: string; title: string; icon: IconNode; run: () => void; active?: boolean }

const PANEL_DRAG = 'application/x-bedrock-panel'
const ACTION_DRAG = 'application/x-bedrock-action'

/** A sidebar's tab icons: click to show, drag to reorder or onto the other sidebar, right-click to move. */
export function SidebarTabs(p: {
  side: 'left' | 'right'
  ids: string[]
  panels: Map<string, Panel>
  active: string
  onSelect: (id: string) => void
  onMove: (id: string, side: 'left' | 'right', before?: string) => void
}) {
  const [over, setOver] = useState(false)
  const accept = (e: React.DragEvent) => e.dataTransfer.types.includes(PANEL_DRAG)
  const drop = (e: React.DragEvent, before?: string) => {
    const id = e.dataTransfer.getData(PANEL_DRAG)
    setOver(false)
    if (!id) return
    e.preventDefault()
    e.stopPropagation()
    p.onMove(id, p.side, before)
  }
  return (
    <span
      className={`tabs${over ? ' drop-target' : ''}`}
      onDragOver={(e) => accept(e) && (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => drop(e)}
    >
      {p.ids.map((id) => {
        const panel = p.panels.get(id)
        if (!panel) return null
        return (
          <button
            key={id}
            title={panel.title}
            aria-label={panel.title}
            className={p.active === id ? 'active' : undefined}
            draggable
            onDragStart={(e) => e.dataTransfer.setData(PANEL_DRAG, id)}
            onDragOver={(e) => accept(e) && e.preventDefault()}
            onDrop={(e) => drop(e, id)}
            onClick={() => p.onSelect(id)}
            onContextMenu={(e) =>
              showContextMenu(e, [{ label: p.side === 'left' ? tx('Переместить в правую панель') : tx('Переместить в левую панель'), icon: ArrowLeftRight, run: () => p.onMove(id, p.side === 'left' ? 'right' : 'left') }])
            }
          >
            <Icon icon={panel.icon} />
          </button>
        )
      })}
    </span>
  )
}

/** Obsidian's ribbon: quick action buttons; right-click to choose which are shown, drag to reorder (personal). */
export function ActionsBar({ actions }: { actions: Action[] }) {
  const [order, setOrder] = useState<string[] | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('bedrock.actions') ?? 'null')
      return Array.isArray(saved) ? saved : null
    } catch {
      return null
    }
  })
  const save = (next: string[]) => {
    setOrder(next)
    localStorage.setItem('bedrock.actions', JSON.stringify(next))
  }
  const byId = new Map(actions.map((a) => [a.id, a]))
  // plugins' ribbon buttons show up without being picked (they come and go with the plugin)
  const listed = order ?? DEFAULT_ACTIONS
  const shown = [...listed, ...actions.map((a) => a.id).filter((id) => id.startsWith('plugin:') && !listed.includes(id))].filter((id) => byId.has(id))
  const configure = (e: React.MouseEvent) =>
    showContextMenu(e, [
      ...actions.map((a) => ({
        label: a.title,
        icon: shown.includes(a.id) ? Check : a.icon,
        run: () => save(shown.includes(a.id) ? shown.filter((x) => x !== a.id) : [...shown, a.id]),
      })),
      { separator: true as const },
      { label: tx('Как было'), run: () => save(DEFAULT_ACTIONS) },
    ])
  return (
    <span className="sidebar-actions" onContextMenu={configure}>
      {shown.map((id) => {
        const a = byId.get(id)!
        return (
          <button
            key={id}
            title={a.title}
            aria-label={a.title}
            className={a.active ? 'active' : undefined}
            onClick={a.run}
            draggable
            onDragStart={(e) => e.dataTransfer.setData(ACTION_DRAG, id)}
            onDragOver={(e) => e.dataTransfer.types.includes(ACTION_DRAG) && e.preventDefault()}
            onDrop={(e) => {
              const from = e.dataTransfer.getData(ACTION_DRAG)
              if (!from || from === id) return
              const next = shown.filter((x) => x !== from)
              next.splice(next.indexOf(id), 0, from)
              save(next)
            }}
          >
            <Icon icon={a.icon} />
          </button>
        )
      })}
      <button title={tx("Настроить кнопки")} aria-label={tx("Настроить кнопки")} className="actions-config" onClick={configure}>
        <Icon icon={SlidersHorizontal} size={14} />
      </button>
    </span>
  )
}
const DEFAULT_ACTIONS = ['new', 'daily', 'graph', 'palette', 'appearance']

/** The vault at the bottom of the left sidebar: its name, connection, settings. */
export function VaultPanel(p: { name: string; status: 'online' | 'connecting' | 'offline'; switcher?: ReactNode; onSettings: () => void; onConnection: () => void }) {
  return (
    <div className="vault-panel">
      <span className={`dot ${p.status}`} />
      {p.switcher ?? <span className="vault-name" title={tx("Хранилище на сервере")}>{p.name}</span>}
      <span className="spacer" />
      <button className="icon-btn" title={tx("Настройки хранилища")} aria-label={tx("Настройки хранилища")} onClick={p.onSettings}><Icon icon={Settings2} size={15} /></button>
      <button className="icon-btn" title={tx("Подключение: сервер и ключ")} aria-label={tx("Подключение")} onClick={p.onConnection}><Icon icon={Unplug} size={15} /></button>
    </div>
  )
}
