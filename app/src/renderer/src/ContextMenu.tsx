// A right-click menu for any module: showContextMenu(event, items). One menu at a time; Esc or a click outside closes it.
import { ChevronRight, type IconNode } from 'lucide'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Icon } from './Icon'
import { MOBILE_MAX_WIDTH, useBackHandler } from './mobile'

export type MenuItem =
  | { label: string; icon?: IconNode; hotkey?: string; danger?: boolean; disabled?: boolean; run: () => void }
  | { separator: true }
  | { label: string; icon?: IconNode; submenu: MenuItem[] }

let host: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

/** Opens a menu at the mouse position (or at `at`). */
export function showContextMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) {
  e.preventDefault?.()
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  root!.render(<Menu key={Math.random()} x={e.clientX} y={e.clientY} items={items} onClose={closeContextMenu} />)
}

export function closeContextMenu() {
  root?.render(null)
}

function cleanSeparators(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = []
  for (const item of items) {
    if ('separator' in item) {
      if (out.length && !('separator' in out[out.length - 1])) out.push(item)
    } else {
      out.push(item)
    }
  }
  if (out.length && 'separator' in out[out.length - 1]) out.pop()
  return out
}

function Menu({ x, y, items: rawItems, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  const items = cleanSeparators(rawItems)
  const mobile = window.innerWidth <= MOBILE_MAX_WIDTH
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  const [open, setOpen] = useState<number | null>(null)

  useEffect(() => {
    if (!mobile && box.current) {
      const r = box.current.getBoundingClientRect()
      setPos({ x: Math.max(4, Math.min(x, innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, innerHeight - r.height - 4)) })
    }
    const away = (ev: Event) => !box.current?.contains(ev.target as Node) && onClose()
    const key = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose()
    addEventListener('pointerdown', away, true)
    addEventListener('keydown', key, true)
    addEventListener('blur', onClose)
    if (!mobile) addEventListener('wheel', onClose, { passive: true })
    return () => {
      removeEventListener('pointerdown', away, true)
      removeEventListener('keydown', key, true)
      removeEventListener('blur', onClose)
      if (!mobile) removeEventListener('wheel', onClose)
    }
  }, [x, y, onClose, mobile])

  const body = (
    <div className={`context-menu${mobile ? ' is-sheet' : ''}`} ref={box} style={mobile ? undefined : { left: pos.x, top: pos.y }} role="menu">
      {mobile && <div className="sheet-handle" aria-hidden="true" />}
      {items.map((item, i) =>
        'separator' in item ? (
          <div key={i} className="context-sep" />
        ) : (
          <div key={i} className="context-item-wrap" onMouseEnter={() => !mobile && setOpen('submenu' in item ? i : null)}>
            <button
              type="button"
              role="menuitem"
              className={`context-item${'danger' in item && item.danger ? ' danger' : ''}`}
              disabled={'disabled' in item && item.disabled}
              onClick={() => {
                if ('submenu' in item) return setOpen(open === i ? null : i)
                onClose()
                item.run()
              }}
            >
              <span className="context-icon">{item.icon && <Icon icon={item.icon} size={mobile ? 17 : 15} />}</span>
              <span className="context-label">{item.label}</span>
              {'hotkey' in item && item.hotkey && !mobile && <span className="context-hotkey">{item.hotkey}</span>}
              {'submenu' in item && (
                <span className={`context-hotkey context-sub-chevron${open === i ? ' open' : ''}`}>
                  <Icon icon={ChevronRight} size={14} />
                </span>
              )}
            </button>
            {'submenu' in item && open === i && (
              <div className={mobile ? 'context-sub-inline' : 'context-menu context-sub'}>
                {item.submenu.map((sub, j) =>
                  'separator' in sub ? (
                    <div key={j} className="context-sep" />
                  ) : 'run' in sub ? (
                    <button key={j} type="button" role="menuitem" className={`context-item${sub.danger ? ' danger' : ''}`} disabled={sub.disabled} onClick={() => (onClose(), sub.run())}>
                      <span className="context-icon">{sub.icon && <Icon icon={sub.icon} size={mobile ? 16 : 15} />}</span>
                      <span className="context-label">{sub.label}</span>
                    </button>
                  ) : null,
                )}
              </div>
            )}
          </div>
        ),
      )}
    </div>
  )

  return mobile ? (
    <div className="context-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      {body}
    </div>
  ) : (
    body
  )
}
