import 'leaflet/dist/leaflet.css'
import * as L from 'leaflet'
import { createElement } from 'lucide'
import { useEffect, useRef } from 'react'
import { iconByName } from '../plugins'

export type MapPoint = { path: string; title: string; at: [number, number]; icon?: string; color?: string }

const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
/** Markers closer than this many pixels merge into one cluster. */
const CLUSTER_PX = 48

/** Bases map view: OpenStreetMap (or custom / dark) tiles, a marker per note, clusters when zoomed out, popup links to the note. */
export function BaseMap({ points, openPath, tiles }: { points: MapPoint[]; openPath: (path: string) => void; tiles?: string }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<{ map: L.Map; layer: L.LayerGroup; draw: () => void; points: MapPoint[] } | null>(null)
  const openRef = useRef(openPath)
  openRef.current = openPath
  const custom = tiles && tiles !== 'dark' ? tiles : null

  useEffect(() => {
    const m = L.map(el.current!, { worldCopyJump: true })
    L.tileLayer(custom ?? OSM, {
      maxZoom: 19,
      attribution: custom ? '' : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m)
    const layer = L.layerGroup().addTo(m)
    const accent = getComputedStyle(el.current!).getPropertyValue('--accent').trim() || '#0d7480'
    const s = { map: m, layer, points: [] as MapPoint[], draw: () => {} }
    s.draw = () => {
      layer.clearLayers()
      const zoom = m.getZoom()
      const cells = new Map<string, MapPoint[]>()
      for (const p of s.points) {
        const px = m.project(p.at, zoom)
        // at the closest zoom everything is shown on its own
        const k = zoom >= m.getMaxZoom() ? p.path : `${Math.floor(px.x / CLUSTER_PX)}:${Math.floor(px.y / CLUSTER_PX)}`
        cells.set(k, [...(cells.get(k) ?? []), p])
      }
      for (const group of cells.values()) {
        if (group.length > 1) {
          const bounds = L.latLngBounds(group.map((p) => p.at))
          const icon = L.divIcon({ className: '', html: `<div class="base-cluster" style="background:${accent}">${group.length}</div>`, iconSize: [34, 34] })
          L.marker(bounds.getCenter(), { icon })
            .bindTooltip(group.map((p) => p.title).slice(0, 8).join(', ') + (group.length > 8 ? '…' : ''))
            .on('click', () => (bounds.getNorthEast().equals(bounds.getSouthWest()) ? m.setView(bounds.getCenter(), m.getMaxZoom()) : m.fitBounds(bounds, { padding: [40, 40] })))
            .addTo(layer)
          continue
        }
        const p = group[0]
        const a = document.createElement('a')
        a.className = 'internal-link'
        a.textContent = p.title
        a.onclick = () => openRef.current(p.path)
        const color = p.color && CSS.supports('color', p.color) ? p.color : accent
        if (p.icon) {
          const box = document.createElement('div')
          box.className = 'base-marker'
          box.style.background = color
          box.append(createElement(iconByName(p.icon)))
          L.marker(p.at, { icon: L.divIcon({ className: '', html: box, iconSize: [26, 26] }) }).bindPopup(a).bindTooltip(p.title).addTo(layer)
        } else {
          // circle markers: Leaflet's default pin images don't survive bundling
          L.circleMarker(p.at, { radius: 8, color, weight: 2, fillOpacity: 0.55 }).bindPopup(a).bindTooltip(p.title).addTo(layer)
        }
      }
    }
    m.on('zoomend', s.draw)
    map.current = s
    const ro = new ResizeObserver(() => m.invalidateSize())
    ro.observe(el.current!)
    return () => {
      ro.disconnect()
      m.remove()
      map.current = null
    }
  }, [custom])

  const key = JSON.stringify(points)
  useEffect(() => {
    const s = map.current!
    s.points = points
    if (points.length) s.map.fitBounds(L.latLngBounds(points.map((p) => p.at)), { padding: [30, 30], maxZoom: 14 })
    else s.map.setView([30, 0], 2)
    s.draw()
  }, [key, custom]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className={`base-map${tiles === 'dark' ? ' is-dark' : ''}`}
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
