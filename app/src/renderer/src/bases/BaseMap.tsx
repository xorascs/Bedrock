import 'leaflet/dist/leaflet.css'
import * as L from 'leaflet'
import { useEffect, useRef } from 'react'

export type MapPoint = { path: string; title: string; at: [number, number] }

/** Bases map view: OpenStreetMap tiles, a marker per note with coordinates, popup links to the note. */
export function BaseMap({ points, openPath }: { points: MapPoint[]; openPath: (path: string) => void }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<{ map: L.Map; layer: L.LayerGroup } | null>(null)
  const openRef = useRef(openPath)
  openRef.current = openPath

  useEffect(() => {
    const m = L.map(el.current!, { worldCopyJump: true })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m)
    map.current = { map: m, layer: L.layerGroup().addTo(m) }
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(el.current!)
    return () => {
      ro.disconnect()
      m.remove()
      map.current = null
    }
  }, [])

  const key = JSON.stringify(points)
  useEffect(() => {
    const s = map.current!
    s.layer.clearLayers()
    const color = getComputedStyle(el.current!).getPropertyValue('--accent').trim() || '#7852ee'
    for (const p of points) {
      const a = document.createElement('a')
      a.className = 'internal-link'
      a.textContent = p.title
      a.onclick = () => openRef.current(p.path)
      // circle markers: Leaflet's default pin images don't survive bundling
      L.circleMarker(p.at, { radius: 8, color, weight: 2, fillOpacity: 0.55 }).bindPopup(a).bindTooltip(p.title).addTo(s.layer)
    }
    if (points.length) s.map.fitBounds(L.latLngBounds(points.map((p) => p.at)), { padding: [30, 30], maxZoom: 14 })
    else s.map.setView([30, 0], 2)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className="base-map"
      ref={el}
      onClickCapture={(e) => {
        // the window must not navigate away: web links (attribution) open in the browser
        const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="http"]')
        if (a) {
          e.preventDefault()
          window.open(a.href)
        }
      }}
    />
  )
}
