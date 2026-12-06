// Fullscreen image lightbox (Obsidian 1.13+): click image to inspect with wheel/pinch zoom, drag pan, and Esc/Back to close.
import { createElement, X, ZoomIn, ZoomOut } from 'lucide'
import { pushBackHandler } from './mobile'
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
    offBack()
    overlay.remove()
    if (current === overlay) current = null
    window.removeEventListener('keydown', onKey)
  }
  const offBack = pushBackHandler(() => (close(), true))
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
  let pinchDist = 0
  let pinchScale = 1
  let touchDrag: { x: number; y: number } | null = null
  overlay.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      touchDrag = null
      pinchDist = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY)
      pinchScale = scale
    } else if (e.touches.length === 1 && scale > 1) {
      touchDrag = { x: e.touches[0].clientX - txPos, y: e.touches[0].clientY - tyPos }
    }
  }, { passive: true })
  overlay.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchDist > 0) {
      e.preventDefault()
      const d = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY)
      setZoom(pinchScale * (d / pinchDist))
    } else if (e.touches.length === 1 && touchDrag && scale > 1) {
      e.preventDefault()
      txPos = e.touches[0].clientX - touchDrag.x
      tyPos = e.touches[0].clientY - touchDrag.y
      apply()
    }
  }, { passive: false })
  overlay.addEventListener('touchend', () => {
    pinchDist = 0
    touchDrag = null
  }, { passive: true })
  overlay.onclick = (e) => {
    if (e.target === overlay) close()
  }

  overlay.append(img, bar)
  document.body.append(overlay)
  current = overlay
  apply()
  window.addEventListener('keydown', onKey)
}
