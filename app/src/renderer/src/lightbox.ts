// Fullscreen image lightbox (Obsidian 1.13+): click image to inspect with wheel zoom, drag pan, and Esc to close.
import { createElement, X, ZoomIn, ZoomOut } from 'lucide'
import { tx } from './i18n.ts'

let current: HTMLElement | null = null

export function openImageLightbox(src: string, alt = '') {
  current?.remove()
  const overlay = document.createElement('div')
  overlay.className = 'lightbox-backdrop'

  let scale = 1
  let txPos = 0
  let tyPos = 0
  let dragging = false
  let sx = 0
  let sy = 0

  const img = document.createElement('img')
  img.className = 'lightbox-img'
  img.src = src
  img.alt = alt
  img.draggable = false

  const bar = document.createElement('div')
  bar.className = 'lightbox-bar'
  const pct = document.createElement('span')
  pct.className = 'lightbox-pct'

  const apply = () => {
    img.style.transform = `translate(${txPos}px, ${tyPos}px) scale(${scale})`
    pct.textContent = `${Math.round(scale * 100)}%`
  }
  const setZoom = (next: number) => {
    scale = Math.max(0.25, Math.min(6, next))
    if (scale <= 1) {
      txPos = 0
      tyPos = 0
    }
    apply()
  }

  const btn = (content: string | SVGElement, title: string, onClick: () => void) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.append(content)
    b.title = title
    b.setAttribute('aria-label', title)
    b.onclick = (e) => (e.stopPropagation(), onClick())
    return b
  }
  bar.append(
    btn(createElement(ZoomOut, { width: 15, height: 15, 'stroke-width': 1.9 }), tx('Уменьшить'), () => setZoom(scale / 1.25)),
    pct,
    btn(createElement(ZoomIn, { width: 15, height: 15, 'stroke-width': 1.9 }), tx('Увеличить'), () => setZoom(scale * 1.25)),
    btn('1:1', tx('Сбросить масштаб'), () => setZoom(1)),
    btn(createElement(X, { width: 15, height: 15, 'stroke-width': 1.9 }), tx('Закрыть'), close),
  )

  function close() {
    overlay.remove()
    if (current === overlay) current = null
    window.removeEventListener('keydown', onKey)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
    else if (e.key === '+' || e.key === '=') setZoom(scale * 1.25)
    else if (e.key === '-') setZoom(scale / 1.25)
    else if (e.key === '0') setZoom(1)
  }

  overlay.onwheel = (e) => {
    e.preventDefault()
    setZoom(scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15))
  }
  img.onmousedown = (e) => {
    e.stopPropagation()
    if (e.button !== 0 || scale <= 1) return
    dragging = true
    sx = e.clientX - txPos
    sy = e.clientY - tyPos
    img.style.cursor = 'grabbing'
  }
  overlay.onmousemove = (e) => {
    if (!dragging) return
    txPos = e.clientX - sx
    tyPos = e.clientY - sy
    apply()
  }
  overlay.onmouseup = () => {
    dragging = false
    img.style.cursor = ''
  }
  overlay.onclick = (e) => {
    if (e.target === overlay) close()
  }

  overlay.append(img, bar)
  document.body.append(overlay)
  current = overlay
  apply()
  window.addEventListener('keydown', onKey)
}
