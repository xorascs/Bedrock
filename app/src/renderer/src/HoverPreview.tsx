import { ExternalLink, X } from 'lucide'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { enhance, renderMarkdown } from './markdown'
import { markLongPressHandled, useBackHandler } from './mobile'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

type Shown = { target: string; markdown: string; x: number; y: number; touch?: boolean }

const OPEN_MS = 350
const CLOSE_MS = 250
const TOUCH_MS = 450

/**
 * Obsidian's Page preview: hovering a link shows the note (or its section) in a popover.
 * In the editor it needs Ctrl/Cmd held, as in Obsidian; in reading view and panels a plain hover does.
 * On touch screens, long-pressing a note link shows the preview card with an Open button.
 * Pictures (png, jpg, gif, svg, …) in the file tree also preview on hover.
 */
export function HoverPreview({ vault, open }: { vault: Vault; open: (target: string) => void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)

  useBackHandler(
    !!shown,
    useCallback(() => (setShown(null), true), []),
  )

  useEffect(() => {
    let openTimer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    let touchTimer: ReturnType<typeof setTimeout> | undefined
    let touchStart: { x: number; y: number } | null = null

    const showFor = (link: HTMLElement, touch: boolean) => {
      const target = link.dataset.target!
      const source = vault.embedSource(target)
      const r = link.getBoundingClientRect()
      setShown(source ? { target, markdown: 'markdown' in source ? source.markdown : `![[${target}]]`, x: r.left, y: r.bottom + 6, touch } : null)
    }

    const over = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (el.closest('.hover-preview')) return clearTimeout(closeTimer)
      const link = el.closest<HTMLElement>('.cm-wikilink[data-target], a.internal-link[data-target], .tree-row[data-target]')
      if (!link) return
      if (link.closest('.cm-content') && !(e.ctrlKey || e.metaKey)) return
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      openTimer = setTimeout(() => showFor(link, false), OPEN_MS)
    }
    const out = () => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      closeTimer = setTimeout(() => setShown((cur) => (cur?.touch ? cur : null)), CLOSE_MS)
    }
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return clearTimeout(touchTimer)
      const el = e.target as HTMLElement | null
      const link = el?.closest<HTMLElement>('.cm-wikilink[data-target], a.internal-link[data-target]')
      if (!link) return
      const t = e.touches[0]
      touchStart = { x: t.clientX, y: t.clientY }
      clearTimeout(touchTimer)
      touchTimer = setTimeout(() => {
        touchStart = null
        markLongPressHandled()
        showFor(link, true)
      }, TOUCH_MS)
    }
    const onTouchMove = (e: TouchEvent) => {
      if (!touchStart || e.touches.length !== 1) return
      const t = e.touches[0]
      if (Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) > 10) {
        clearTimeout(touchTimer)
        touchStart = null
      }
    }
    const cancelTouch = () => {
      clearTimeout(touchTimer)
      touchStart = null
    }
    const away = (e: PointerEvent) => {
      if (!card.current?.contains(e.target as Node)) setShown((cur) => (cur?.touch ? null : cur))
    }
    const hide = () => setShown(null)
    document.addEventListener('mouseover', over)
    document.addEventListener('mouseout', out)
    document.addEventListener('keydown', hide)
    document.addEventListener('touchstart', onTouchStart, { passive: true })
    document.addEventListener('touchmove', onTouchMove, { passive: true })
    document.addEventListener('touchend', cancelTouch, { passive: true })
    document.addEventListener('touchcancel', cancelTouch, { passive: true })
    document.addEventListener('pointerdown', away, true)
    return () => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      clearTimeout(touchTimer)
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      document.removeEventListener('keydown', hide)
      document.removeEventListener('touchstart', onTouchStart)
      document.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('touchend', cancelTouch)
      document.removeEventListener('touchcancel', cancelTouch)
      document.removeEventListener('pointerdown', away, true)
    }
  }, [vault])

  useEffect(() => {
    const el = box.current
    if (!el || !shown) return
    el.innerHTML = renderMarkdown(shown.markdown)
    enhance(el, (t) => vault.embedSource(t))
    for (const input of el.querySelectorAll<HTMLInputElement>('input')) input.disabled = true
  }, [shown, vault])

  if (!shown) return null
  const width = Math.min(420, window.innerWidth - 16)
  const left = Math.max(8, Math.min(shown.x, window.innerWidth - width - 8))
  const below = shown.y + 300 < window.innerHeight
  return (
    <div
      ref={card}
      className={`hover-preview${shown.touch ? ' is-touch' : ''}`}
      style={{ left, width, ...(below ? { top: Math.max(8, shown.y) } : { bottom: Math.max(12, window.innerHeight - shown.y + 30) }) }}
    >
      {shown.touch && (
        <div className="hover-preview-head">
          <span className="hover-preview-title">{shown.target}</span>
          <button
            type="button"
            className="icon-btn"
            title={tx('Открыть')}
            aria-label={tx('Открыть')}
            onClick={() => {
              const target = shown.target
              setShown(null)
              open(target)
            }}
          >
            <Icon icon={ExternalLink} size={15} />
          </button>
          <button type="button" className="icon-btn" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={() => setShown(null)}>
            <Icon icon={X} size={15} />
          </button>
        </div>
      )}
      <div
        className="hover-preview-body markdown-body"
        ref={box}
        onClick={(e) => {
          const link = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link')
          if (link) {
            setShown(null)
            open(link.dataset.target!)
          }
        }}
      />
    </div>
  )
}
