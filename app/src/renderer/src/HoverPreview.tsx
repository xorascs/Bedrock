import { useEffect, useRef, useState } from 'react'
import { enhance, renderMarkdown } from './markdown'
import type { Vault } from './vault'

type Shown = { target: string; markdown: string; x: number; y: number }

const OPEN_MS = 350
const CLOSE_MS = 250

/**
 * Obsidian's Page preview: hovering a link shows the note (or its section) in a popover.
 * In the editor it needs Ctrl/Cmd held, as in Obsidian; in reading view and panels a plain hover does.
 * Pictures (png, jpg, gif, svg, …) in the file tree also preview on hover.
 */
export function HoverPreview({ vault, open }: { vault: Vault; open: (target: string) => void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let openTimer: ReturnType<typeof setTimeout> | undefined
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    const over = (e: MouseEvent) => {
      const el = e.target as HTMLElement
      if (el.closest('.hover-preview')) return clearTimeout(closeTimer)
      const link = el.closest<HTMLElement>('.cm-wikilink[data-target], a.internal-link[data-target], .tree-row[data-target]')
      if (!link) return
      if (link.closest('.cm-content') && !(e.ctrlKey || e.metaKey)) return
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      openTimer = setTimeout(() => {
        const target = link.dataset.target!
        const source = vault.embedSource(target)
        const r = link.getBoundingClientRect()
        setShown(source ? { target, markdown: 'markdown' in source ? source.markdown : `![[${target}]]`, x: r.left, y: r.bottom + 6 } : null) // an attachment previews as itself
      }, OPEN_MS)
    }
    const out = () => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      closeTimer = setTimeout(() => setShown(null), CLOSE_MS)
    }
    const hide = () => setShown(null)
    document.addEventListener('mouseover', over)
    document.addEventListener('mouseout', out)
    document.addEventListener('keydown', hide)
    return () => {
      clearTimeout(openTimer)
      clearTimeout(closeTimer)
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      document.removeEventListener('keydown', hide)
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
  const width = 420
  const left = Math.max(8, Math.min(shown.x, window.innerWidth - width - 8))
  const below = shown.y + 300 < window.innerHeight
  return (
    <div
      className="hover-preview markdown-body"
      style={{ left, width, ...(below ? { top: shown.y } : { bottom: window.innerHeight - shown.y + 30 }) }}
      ref={box}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link')
        if (link) {
          setShown(null)
          open(link.dataset.target!)
        }
      }}
    />
  )
}
