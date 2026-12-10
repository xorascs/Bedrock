import { toBlob } from 'html-to-image'
import { type IconNode, BoxSelect, ExternalLink, FilePlus, FileText, Folder, Globe, Group, Image as ImageIcon, ImageDown, LayoutDashboard, LayoutTemplate, Link2, Lock, Maximize, Minus, PaintBucket, Pencil, Plus, Redo2, Search, Settings2, SquareDashedMousePointer, StickyNote, Tags, Trash2, Undo2 } from 'lucide'
import { flushSync } from 'react-dom'
import { memo, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { type CanvasEdge, type CanvasNode, CANVAS_COLORS, canvasEdges, canvasNodes, canvasProperties, cardText, colorOf, ensureCardText, newId, nodeText, setCanvasProperties, setCardText, type Side, sortedNodes } from '../../../../shared/canvas.ts'
import { BaseFile } from './BaseView'
import { CardEditor } from './CardEditor'
import { Editor } from './Editor'
import { draggedKeys, DRAG_ITEMS } from './Explorer'
import { vaultLinkHost } from './linkHost'
import type { LinkHost } from './livePreview'
import { parseBase } from './bases/base'
import './canvas-extra.css'
import { type Align, align, arrange, bounds, type Box, distribute, pinchViewport, type Positions, snap } from './canvasLayout'
import { anchor, arrow, curve, DIR, dashOf, edgeGeometry, edgeSlots, nearestSide, type Slot } from '../../../../shared/canvasGeometry.ts'
import { subgraph, toCSharpStates, toGraphJson, toMermaid } from '../../../../shared/canvasExport.ts'
import { isAndroid, isNonDesktop } from './mobile'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { type MenuItem, showContextMenu } from './ContextMenu'
import { downloadBlob } from './download'
import { Icon } from './Icon'
import { displayName, headings, linkTargets } from './links'
import { enhance, type EmbedSource, mediaElement, renderMarkdown } from './markdown'
import { Palette, type PaletteItem } from './Palette'
import { DRAG } from './Panels'
import { PdfViewer } from './PdfViewer'
import { parsePropsYaml, renderProperties, stringifyPropsYaml } from './properties'
import { onRenderChange } from './renderSettings'
import { useDocVersion } from './useDoc'
import { fileUrl, mediaKind, type Vault } from './vault'
import { tx } from './i18n.ts'

type Point = { x: number; y: number }
/** screen = world × zoom + (x, y) */
type Viewport = Point & { zoom: number }
type Drag =
  | { kind: 'pan'; start: Point; from: Viewport; moved: boolean; clear: boolean; rmb?: boolean; select?: string } // select: a card tapped, not dragged
  | { kind: 'move'; start: Point; orig: Map<string, Point>; box: Omit<Box, 'id'> }
  | { kind: 'resize'; id: string; start: Point; w: number; h: number }
  | { kind: 'connect'; from: string; side: Side; at: Point }
  | { kind: 'box'; start: Point; at: Point; add?: boolean }
  | { kind: 'reconnect'; edge: string; end: 'from' | 'to'; at: Point }
type Pick = { placeholder: string; items: PaletteItem[]; onPick: (item: PaletteItem) => void }
type Popover = 'web' | 'export' | 'settings' | 'find' | 'props' | null

const SIDES = Object.keys(DIR) as Side[]
const ONE_SLOT: Slot = { index: 0, count: 1 }
/** width / height of a screen frame. */
const ASPECT = { '16:9': 16 / 9, '9:16': 9 / 16 } as const
type Preset = { label: string; node: Omit<CanvasNode, 'id' | 'z' | 'x' | 'y'>; text?: string }
const presets = (): Preset[] => [
  { label: tx('Экран UI 16:9'), node: { type: 'group', width: 960, height: 540, aspect: '16:9', label: tx('Экран 16:9'), color: '5' } },
  { label: tx('Экран UI 9:16'), node: { type: 'group', width: 450, height: 800, aspect: '9:16', label: tx('Экран 9:16'), color: '5' } },
  { label: tx('Состояние FSM'), node: { type: 'text', width: 220, height: 120, color: '4' }, text: `## Idle\n\n- ${tx('вход')}:\n- ${tx('выход')}:` },
  { label: tx('Узел диалога / квеста'), node: { type: 'text', width: 320, height: 180, color: '6' }, text: `**NPC:** ${tx('реплика')}\n\n1. → ${tx('ответ')} A\n2. → ${tx('ответ')} B` },
  { label: tx('Событие / RPC'), node: { type: 'text', width: 260, height: 110, color: '2' }, text: `### ⚡ ${tx('Событие')}\n\`OnEvent(args)\`` },
]
const clampZoom = (z: number) => (Number.isFinite(z) ? Math.min(2, Math.max(0.1, z)) : 1)
/** Touch screens below this zoom show light placeholders instead of card content (it is unreadable there anyway). */
const LITE_ZOOM = 0.25
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

const padded = (b: { x0: number; y0: number; x1: number; y1: number }, p: number) => ({ x0: b.x0 - p, y0: b.y0 - p, x1: b.x1 + p, y1: b.y1 + p })

/** The world area on screen plus half a screen around it; null before the first layout, when no card content mounts. */
function visibleWorld(el: HTMLElement | null, v: Viewport) {
  if (!el || !el.clientWidth || !el.clientHeight) return null
  const w = el.clientWidth / v.zoom, h = el.clientHeight / v.zoom
  const x0 = -v.x / v.zoom, y0 = -v.y / v.zoom
  return { x0: x0 - w / 2, y0: y0 - h / 2, x1: x0 + w * 1.5, y1: y0 + h * 1.5 }
}
const COLOR_NAMES: Record<string, string> = { '1': tx('Красный'), '2': tx('Оранжевый'), '3': tx('Жёлтый'), '4': tx('Зелёный'), '5': tx('Бирюзовый'), '6': tx('Фиолетовый') }
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

/** Personal canvas settings (this computer), the same for every canvas. */
type Settings = { snapGrid: boolean; snapObjects: boolean; gridSize: number }
const SETTINGS_KEY = 'bedrock.canvas'
function useSettings(): [Settings, (patch: Partial<Settings>) => void] {
  const [s, setS] = useState<Settings>(() => ({ snapGrid: true, snapObjects: true, gridSize: 20, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }))
  return [
    s,
    (patch) => {
      const next = { ...s, ...patch }
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
      setS(next)
    },
  ]
}

type Props = { id: string; doc: Y.Doc; vault: Vault; awareness: Awareness; open: (target: string) => void; openFile: (id: string) => void; embedded?: boolean }

/** Obsidian Canvas: cards, notes, files and groups joined by arrows, edited together with colleagues' cursors visible. */
const OPENING_KEY = 'bedrock.canvas.opening'
const storage = {
  get: () => { try { return sessionStorage.getItem(OPENING_KEY) } catch { return null } },
  set: (v: string | null) => { try { if (v === null) sessionStorage.removeItem(OPENING_KEY); else sessionStorage.setItem(OPENING_KEY, v) } catch { /* private mode */ } },
}

/**
 * Crash-loop guard: while a canvas is opening, its id sits in sessionStorage. If the browser kills the page (iOS memory
 * limit) and restores this tab, the canvas waits for a click instead of mounting again and crashing again.
 */
export function CanvasView(props: Props) {
  const [held, setHeld] = useState(() => storage.get() === props.id)
  useEffect(() => {
    if (held) return
    storage.set(props.id)
    const clear = () => {
      if (storage.get() === props.id) storage.set(null)
    }
    const t = setTimeout(clear, 10_000)
    addEventListener('pagehide', clear) // an ordinary reload or navigation is not a crash
    return () => {
      clearTimeout(t)
      removeEventListener('pagehide', clear)
      clear()
    }
  }, [props.id, held])
  if (held) {
    return (
      <div className="canvas cv-held">
        <p className="muted">{tx('Страница перезагрузилась, пока открывался этот холст — возможно, ему не хватило памяти.')}</p>
        <button className="btn-primary" onClick={() => (storage.set(null), setHeld(false))}>{tx('Открыть холст')}</button>
      </div>
    )
  }
  return <CanvasBoard {...props} />
}

function CanvasBoard({ id, doc, vault, awareness, open, openFile, embedded }: Props) {
  const nodes = canvasNodes(doc)
  const edges = canvasEdges(doc)
  useDocVersion(doc)
  const undo = useMemo(() => new Y.UndoManager([canvasNodes(doc), canvasEdges(doc)]), [doc])
  useEffect(() => () => undo.destroy(), [undo])

  const box = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [edgeSel, setEdgeSel] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null) // node (text / group label) or edge (label) being typed in
  const startEditing = (targetId: string | null) => {
    if (targetId && !ro) ensureCardText(doc, targetId)
    setEditing(targetId)
  }
  const [pick, setPick] = useState<Pick | null>(null)
  const [popover, setPopover] = useState<Popover>(null)
  const [settings, setSettings] = useSettings()
  const [exporting, setExporting] = useState(false)
  /** Selection mode (touch has no Shift): a tap adds or removes a card, a drag on empty space draws a selection box. */
  const [multi, setMulti] = useState(false)
  // Pan / zoom write straight to the DOM; React state catches up once the gesture pauses (zoom %, cursor size).
  const vpRef = useRef<Viewport>({ x: 0, y: 0, zoom: 1 })
  const vp = vpRef.current
  const [, commitVp] = useState(vp)
  const commitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(commitTimer.current), [])
  const gridRef = useRef(settings.gridSize)
  gridRef.current = settings.gridSize
  const setVp = (v: Viewport) => {
    vpRef.current = v
    if (world.current) world.current.style.transform = worldTransform(v)
    if (box.current) Object.assign(box.current.style, gridStyle(v, gridRef.current))
    clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(() => commitVp(vpRef.current), 120)
  }
  const roKey = `bedrock.canvas.readonly.${id}`
  const [ro, setRo] = useState(() => localStorage.getItem(roKey) === '1')
  const space = useRef(false)
  const drag = useRef<Drag | null>(null)
  const touchPts = useRef(new Map<number, Point>())
  const pinch = useRef<{ ids: [number, number]; a0: Point; b0: Point; from: Viewport } | null>(null)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPressStart = useRef<Point | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)

  const ownPath = vault.entry(id)?.path ?? ''
  const folder = ownPath.slice(0, ownPath.lastIndexOf('/') + 1)
  /** For notes edited right in their file cards. */
  const host = useMemo<LinkHost>(() => ({
    ...vaultLinkHost(vault, () => ownPath),
    exists: (t) => !!vault.resolve(t),
    open,
    names: () => vault.list().map((n) => displayName(n.path)),
    embed: (t) => vault.embedSource(t),
    saveAttachment: (name, bytes) => vault.saveAttachment(name, bytes),
  }), [vault, ownPath, open])

  const toWorld = (clientX: number, clientY: number): Point => {
    const r = box.current!.getBoundingClientRect()
    const v = vpRef.current
    return { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom }
  }
  const centre = (): Point => {
    const r = box.current!.getBoundingClientRect()
    return toWorld(r.left + r.width / 2, r.top + r.height / 2)
  }

  /** Pans and zooms so these cards fill the view (not closer than 100%). */
  const zoomTo = useCallback((list: CanvasNode[]) => {
    const el = box.current
    if (!el) return
    if (!list.length) return setVp({ x: el.clientWidth / 2, y: el.clientHeight / 2, zoom: 1 })
    const { x0, y0, x1, y1 } = bounds(list)
    const zoom = clampZoom(Math.min(1, (el.clientWidth - 80) / Math.max(1, x1 - x0), (el.clientHeight - 80) / Math.max(1, y1 - y0)))
    setVp({ zoom, x: el.clientWidth / 2 - ((x0 + x1) / 2) * zoom, y: el.clientHeight / 2 - ((y0 + y1) / 2) * zoom })
  }, [])
  const fit = useCallback(() => zoomTo([...canvasNodes(doc).values()]), [doc, zoomTo])
  useEffect(fit, [fit]) // whole canvas in view on open

  // Wheel: scroll pans, Alt+wheel pans along X, Ctrl+wheel zooms at the pointer (non-passive, so the page itself doesn't zoom).
  useEffect(() => {
    const el = box.current!
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.cv-scroll, .cv-nodrag .base-body, .cv-popover, .cv-file-edit, .cv-cm')) return // a long card scrolls itself
      e.preventDefault()
      const v = vpRef.current
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        const mx = e.clientX - r.left, my = e.clientY - r.top
        const zoom = clampZoom(v.zoom * Math.exp(-e.deltaY * 0.0015))
        setVp({ zoom, x: mx - ((mx - v.x) * zoom) / v.zoom, y: my - ((my - v.y) * zoom) / v.zoom })
      } else if (e.altKey) setVp({ ...v, x: v.x - (e.deltaY || e.deltaX) }) // Alt+wheel: along X
      else setVp({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Space held: drag pans, and a card being dragged doesn't snap.
  useEffect(() => {
    const set = (on: boolean) => {
      space.current = on
      box.current?.classList.toggle('cv-space', on)
    }
    const down = (e: KeyboardEvent) => e.code === 'Space' && !(e.target as HTMLElement).closest?.('textarea, input, select, [contenteditable="true"]') && set(true)
    const up = (e: KeyboardEvent) => e.code === 'Space' && set(false)
    const blur = () => set(false)
    addEventListener('keydown', down)
    addEventListener('keyup', up)
    addEventListener('blur', blur)
    return () => {
      removeEventListener('keydown', down)
      removeEventListener('keyup', up)
      removeEventListener('blur', blur)
    }
  }, [])

  // Presence: this canvas is "open" for the file tree, and the pointer is shared while it is over the canvas.
  useEffect(() => {
    if (embedded) return // inside a note: the note is what is open
    awareness.setLocalStateField('doc', id)
    return () => {
      awareness.setLocalStateField('doc', null)
      awareness.setLocalStateField('canvas', null)
    }
  }, [id, awareness, embedded])
  const lastCursor = useRef(0)
  const shareCursor = (p: Point | null) => {
    const now = performance.now()
    if (embedded || (p && now - lastCursor.current < 60)) return
    lastCursor.current = now
    awareness.setLocalStateField('canvas', p && { doc: id, x: Math.round(p.x), y: Math.round(p.y) })
  }

  // --- changes ---
  const maxZ = () => Math.max(0, ...[...nodes.values()].map((m) => m.z ?? 0))
  const update = (nid: string, patch: Partial<CanvasNode>) => {
    const n = nodes.get(nid)
    if (n) nodes.set(nid, clean({ ...n, ...patch }))
  }
  const setEdge = (eid: string, patch: Partial<CanvasEdge>) => {
    undo.stopCapturing()
    const e = edges.get(eid)
    if (e) edges.set(eid, clean({ ...e, ...patch }))
  }
  const addNode = (n: Omit<CanvasNode, 'id' | 'z'>) => {
    const nid = newId()
    undo.stopCapturing()
    nodes.set(nid, { ...n, id: nid, z: maxZ() + 1 })
    setSelected(new Set([nid]))
    setEdgeSel(null)
    return nid
  }
  const addText = (at: Point) => {
    const nid = addNode({ type: 'text', x: Math.round(at.x - 125), y: Math.round(at.y - 30), width: 250, height: 60 })
    startEditing(nid)
  }
  /** Game-design cards: a screen frame (a group that keeps 16:9 / 9:16), an FSM state, a dialogue node, an event. */
  const addPreset = (p: Preset, at: Point) => {
    const nid = addNode({ ...p.node, x: Math.round(at.x - p.node.width / 2), y: Math.round(at.y - p.node.height / 2) })
    if (p.text) setCardText(doc, nid, p.text)
    if (p.node.type === 'group') update(nid, { z: Math.min(0, ...[...nodes.values()].map((m) => m.z ?? 0)) - 1 }) // frames sit behind the cards put in them
  }
  /** The selection (and what selected groups hold) as a JSON graph, a C# enum with transitions, or Mermaid, to the clipboard. */
  const subgraphMenu = (sel: Set<string>): MenuItem[] => {
    const g = subgraph([...nodes.values()], [...edges.values()], sel, (n) => nodeText(doc, n))
    const copy = (text: string, what: string) => () => void navigator.clipboard.writeText(text).then(() => notify(tx('{0} скопирован', what), 'info'))
    if (!g.nodes.length) return [{ label: tx('Нет карточек в выделении'), disabled: true, run: () => {} }]
    return [
      { label: tx('JSON-граф (Unity) — {0} узл., {1} связ.', g.nodes.length, g.edges.length), run: copy(toGraphJson(g), 'JSON') },
      { label: tx('C# enum + переходы'), run: copy(toCSharpStates(g), 'C#') },
      { label: tx('Mermaid: диаграмма состояний'), run: copy(toMermaid(g, 'state'), 'Mermaid') },
      { label: tx('Mermaid: блок-схема'), run: copy(toMermaid(g, 'flow'), 'Mermaid') },
    ]
  }
  const presetMenu = (at: Point): MenuItem[] => presets().map((p) => ({ label: p.label, run: () => addPreset(p, at) }))
  const addFile = (path: string, at: Point) => addNode({ type: 'file', file: path, x: Math.round(at.x - 200), y: Math.round(at.y - 150), width: 400, height: 300 })
  const addWeb = (raw: string) => {
    let url = raw.trim()
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`
    try {
      url = new URL(url).href
    } catch {
      return void notify(tx('Неверный адрес'))
    }
    const c = centre()
    addNode({ type: 'link', url, x: Math.round(c.x - 300), y: Math.round(c.y - 220), width: 600, height: 440 })
    setPopover(null)
  }
  const addGroup = () => {
    const inside = [...selected].map((s) => nodes.get(s)).filter((n): n is CanvasNode => !!n)
    if (!inside.length) {
      const c = centre()
      return addNode({ type: 'group', label: tx('Группа'), x: Math.round(c.x - 300), y: Math.round(c.y - 200), width: 600, height: 400 })
    }
    const pad = 30
    const b = bounds(inside)
    addNode({ type: 'group', label: tx('Группа'), x: b.x0 - pad, y: b.y0 - pad, width: b.x1 - b.x0 + 2 * pad, height: b.y1 - b.y0 + 2 * pad })
  }
  /** Every file of a folder (and its subfolders) as cards in a grid, inside a group named after the folder. */
  const addFolder = async (dir: string) => {
    const files = vault.allFiles().filter((f) => f.path.startsWith(`${dir}/`) && f.id !== id).sort((a, b) => a.path.localeCompare(b.path, 'ru', { numeric: true }))
    if (!files.length) return void notify(tx('В папке нет файлов'))
    if (
      files.length > 60 &&
      !(await confirmDialog({
        title: tx('Добавить карточки на холст?'),
        message: tx("Добавить {0} карточек?", files.length),
        confirmLabel: tx('Добавить'),
      }))
    ) return
    const w = 400, h = 300, gap = 40, pad = 40
    const pos = arrange(files.map((f) => ({ id: f.id, x: 0, y: 0, width: w, height: h })), 'grid', gap)
    const cols = Math.ceil(Math.sqrt(files.length)), rows = Math.ceil(files.length / cols)
    const gw = cols * (w + gap) - gap + 2 * pad, gh = rows * (h + gap) - gap + 2 * pad
    const c = centre()
    const x0 = Math.round(c.x - gw / 2), y0 = Math.round(c.y - gh / 2)
    const gid = newId()
    undo.stopCapturing()
    doc.transact(() => {
      let z = maxZ()
      nodes.set(gid, { id: gid, type: 'group', label: dir.split('/').pop(), x: x0, y: y0, width: gw, height: gh, z: ++z })
      for (const f of files) {
        const nid = newId()
        const p = pos.get(f.id)!
        nodes.set(nid, { id: nid, type: 'file', file: f.path, x: x0 + pad + p.x, y: y0 + pad + p.y, width: w, height: h, z: ++z })
      }
    })
    setSelected(new Set([gid]))
    zoomTo([nodes.get(gid)!])
  }
  const removeIds = (ids: Set<string>, edgeId?: string | null) => {
    undo.stopCapturing()
    doc.transact(() => {
      for (const s of ids) nodes.delete(s)
      for (const e of [...edges.values()]) if (ids.has(e.fromNode) || ids.has(e.toNode) || e.id === edgeId) edges.delete(e.id)
    })
    setSelected(new Set())
    setEdgeSel(null)
  }
  const removeSelected = () => removeIds(selected, edgeSel)
  const setColorOf = (ids: Set<string>, color?: string) => {
    undo.stopCapturing()
    doc.transact(() => {
      for (const s of ids) update(s, { color })
    })
  }
  const setColor = (color?: string) => {
    setColorOf(selected, color)
    if (edgeSel) setEdge(edgeSel, { color })
  }
  /** Front: above every card; back: below every card (groups always stay under cards, as in Obsidian). */
  const restack = (ids: Set<string>, where: 'front' | 'back') => {
    const list = [...ids].map((s) => nodes.get(s)).filter((n): n is CanvasNode => !!n).sort((a, b) => (a.z ?? 0) - (b.z ?? 0))
    undo.stopCapturing()
    doc.transact(() => {
      if (where === 'front') {
        let z = maxZ()
        for (const n of list) update(n.id, { z: ++z })
      } else {
        let z = Math.min(0, ...[...nodes.values()].map((m) => m.z ?? 0)) - list.length
        for (const n of list) update(n.id, { z: z++ })
      }
    })
  }
  /** Moves cards to new places; a moved group takes the cards inside it along. */
  const applyPositions = (pos: Positions) => {
    undo.stopCapturing()
    doc.transact(() => {
      const moved = new Set(pos.keys())
      for (const [nid, p] of pos) {
        const n = nodes.get(nid)
        if (!n) continue
        const dx = p.x - n.x, dy = p.y - n.y
        if (!dx && !dy) continue
        if (n.type === 'group') {
          for (const c of contents(nodes, n)) {
            if (moved.has(c.id)) continue
            update(c.id, { x: c.x + dx, y: c.y + dy })
            moved.add(c.id)
          }
        }
        update(nid, p)
      }
    })
  }
  /** Alt-drag: copies of the cards (and the arrows between them), on top, in the same places. */
  const duplicate = (src: CanvasNode[], sel: Set<string>) => {
    const ids = new Map<string, string>()
    doc.transact(() => {
      let z = maxZ()
      for (const n of [...src].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))) {
        const nid = newId()
        ids.set(n.id, nid)
        const { text: _t, ...rest } = n
        nodes.set(nid, { ...rest, id: nid, z: ++z })
        if (n.type === 'text') {
          const txt = nodeText(doc, n)
          if (txt) setCardText(doc, nid, txt)
        }
      }
      for (const e of [...edges.values()]) {
        if (!ids.has(e.fromNode) || !ids.has(e.toNode)) continue
        const eid = newId()
        edges.set(eid, { ...e, id: eid, fromNode: ids.get(e.fromNode)!, toNode: ids.get(e.toNode)! })
      }
    })
    return { list: src.map((n) => nodes.get(ids.get(n.id)!)!), sel: new Set([...sel].map((s) => ids.get(s)!).filter(Boolean)) }
  }

  /** A text card becomes a note next to the canvas (named by its first line) and the card shows that note. */
  const toNote = (n: CanvasNode) => {
    const text = nodeText(doc, n)
    const nid = vault.newNote(folder)
    vault.replaceText(nid, text)
    const title = text
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').replace(/[\\/:*?"<>|#^[\]]/g, '').trim())
      .find(Boolean)
      ?.slice(0, 60)
      .trim()
    if (title && !vault.idByPath(`${folder}${title}.md`)) vault.rename(nid, `${folder}${title}`)
    const path = vault.entry(nid)?.path
    if (!path) return
    const { text: _t, ...rest } = nodes.get(n.id) ?? n
    undo.stopCapturing()
    nodes.set(n.id, { ...rest, type: 'file', file: path })
  }
  const narrow = (n: CanvasNode) => {
    const fid = n.file ? vault.resolve(n.file) : undefined
    const text = fid ? vault.text(fid) : ''
    const blocks = text.split('\n').flatMap((line) => {
      const m = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(line)
      return m ? [{ id: `#^${m[1]}`, label: `^${m[1]}`, detail: line.replace(/\s*\^[A-Za-z0-9-]+\s*$/, '').slice(0, 80) }] : []
    })
    setPick({
      placeholder: tx('Заголовок или блок заметки…'),
      items: [{ id: 'all', label: tx('Вся заметка') }, ...headings(text).map((h) => ({ id: `#${h.text}`, label: `${'#'.repeat(h.level)} ${h.text}` })), ...blocks],
      onPick: (item) => (undo.stopCapturing(), update(n.id, { subpath: item.id === 'all' ? undefined : item.id })),
    })
  }
  const replaceFile = (n: CanvasNode) =>
    setPick({
      placeholder: tx('Другой файл для карточки…'),
      items: fileItems(),
      onPick: (item) => (undo.stopCapturing(), update(n.id, { file: vault.entry(item.id)!.path, subpath: undefined })),
    })
  const fileItems = () => vault.allFiles().filter((f) => f.id !== id).map((f) => ({ id: f.id, label: displayName(f.path), detail: f.path }))
  const openNode = (n: CanvasNode) => {
    const fid = n.file ? vault.resolve(n.file) : undefined
    if (fid) openFile(fid)
  }

  // --- menus ---
  const colorMenu = (apply: (c?: string) => void): MenuItem => ({
    label: tx('Цвет'),
    icon: PaintBucket,
    submenu: [{ label: tx('Без цвета'), run: () => apply(undefined) }, ...Object.keys(CANVAS_COLORS).map((k) => ({ label: COLOR_NAMES[k], run: () => apply(k) }))],
  })
  const arrangeMenu = (ids: Set<string>): MenuItem[] => {
    const list = () => [...ids].map((s) => nodes.get(s)).filter((n): n is CanvasNode => !!n)
    const aligns: [Align, string][] = [['left', tx('По левому краю')], ['right', tx('По правому краю')], ['top', tx('По верхнему краю')], ['bottom', tx('По нижнему краю')], ['hcenter', tx('Центры на одной вертикали')], ['vcenter', tx('Центры на одной горизонтали')]]
    return [
      { label: tx('Выровнять'), submenu: aligns.map(([k, label]) => ({ label, run: () => applyPositions(align(list(), k)) })) },
      { label: tx('Распределить'), submenu: [{ label: tx('По горизонтали'), run: () => applyPositions(distribute(list(), 'x')) }, { label: tx('По вертикали'), run: () => applyPositions(distribute(list(), 'y')) }] },
      {
        label: tx('Расположить'),
        submenu: [
          { label: tx('В строку'), run: () => applyPositions(arrange(list(), 'row')) },
          { label: tx('В столбец'), run: () => applyPositions(arrange(list(), 'column')) },
          { label: tx('Сеткой'), run: () => applyPositions(arrange(list(), 'grid')) },
        ],
      },
    ]
  }
  const nodeMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void }, n: CanvasNode) => {
    let sel = selected
    if (!sel.has(n.id)) {
      sel = new Set([n.id])
      setSelected(sel)
      setEdgeSel(null)
    }
    const items: MenuItem[] = []
    if (n.type === 'text' && !ro) items.push({ label: tx('Изменить'), icon: Pencil, run: () => startEditing(n.id) }, { label: tx('Превратить в заметку'), icon: FilePlus, run: () => toNote(n) })
    if (n.type === 'file' && n.file) {
      items.push({ label: tx('Открыть'), icon: ExternalLink, run: () => openNode(n) })
      if (!ro && n.file.endsWith('.md')) items.push({ label: tx('Сузить до заголовка или блока…'), run: () => narrow(n) })
      if (!ro) items.push({ label: tx('Заменить файл…'), run: () => replaceFile(n) })
    }
    if (n.type === 'link' && n.url) items.push({ label: tx('Открыть в браузере'), icon: ExternalLink, run: () => window.open(n.url) })
    if (n.type === 'group' && !ro) {
      items.push({ label: tx('Переименовать группу'), icon: Pencil, run: () => setEditing(n.id) })
      const frame = (aspect: CanvasNode['aspect']) => () => (undo.stopCapturing(), update(n.id, aspect ? { aspect, height: Math.round(n.width / ASPECT[aspect]) } : { aspect: undefined }))
      items.push({
        label: tx('Пропорции фрейма'),
        submenu: [
          { label: `16:9${n.aspect === '16:9' ? ' ✓' : ''}`, run: frame('16:9') },
          { label: `9:16${n.aspect === '9:16' ? ' ✓' : ''}`, run: frame('9:16') },
          { label: tx('Свободно') + (n.aspect ? '' : ' ✓'), run: frame(undefined) },
        ],
      })
      items.push({
        label: tx('Фон группы'),
        icon: ImageIcon,
        submenu: [
          { label: tx('Выбрать картинку…'), run: () => setPick({ placeholder: tx('Картинка для фона группы…'), items: fileItems().filter((f) => mediaKind(f.detail) === 'image'), onPick: (item) => (undo.stopCapturing(), update(n.id, { background: vault.entry(item.id)!.path })) }) },
          ...(n.background
            ? [
                { label: tx('Заполнить'), run: () => update(n.id, { backgroundStyle: 'cover' }) },
                { label: tx('Сохранить пропорции'), run: () => update(n.id, { backgroundStyle: 'ratio' }) },
                { label: tx('Повторять'), run: () => update(n.id, { backgroundStyle: 'repeat' }) },
                { label: tx('Убрать фон'), run: () => update(n.id, { background: undefined, backgroundStyle: undefined }) },
              ]
            : []),
        ],
      })
    }
    if (!ro) {
      items.push({ separator: true }, colorMenu((c) => setColorOf(sel, c)), { label: tx('На передний план'), run: () => restack(sel, 'front') }, { label: tx('На задний план'), run: () => restack(sel, 'back') })
      if (sel.size > 1) items.push({ separator: true }, ...arrangeMenu(sel))
    }
    items.push({ separator: true }, { label: tx('Показать выделенное'), hotkey: 'Shift+2', run: () => zoomTo(nodesOf(sel)) })
    items.push({ label: tx('Экспорт выделенного'), submenu: subgraphMenu(sel) })
    if (!ro) items.push({ separator: true }, { label: tx('Удалить'), icon: Trash2, danger: true, hotkey: 'Delete', run: () => removeIds(sel) })
    showContextMenu(e, items.filter((x, i) => !('separator' in x) || i > 0))
  }
  const edgeMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void }, edge: CanvasEdge) => {
    const from = nodes.get(edge.fromNode), to = nodes.get(edge.toNode)
    const items: MenuItem[] = []
    if (!ro) {
      items.push(
        {
          label: tx('Стрелки'),
          submenu: [
            { label: tx('Без стрелок'), run: () => setEdge(edge.id, { fromEnd: undefined, toEnd: 'none' }) },
            { label: tx('В одну сторону'), run: () => setEdge(edge.id, { fromEnd: undefined, toEnd: undefined }) },
            { label: tx('В обе стороны'), run: () => setEdge(edge.id, { fromEnd: 'arrow', toEnd: undefined }) },
          ],
        },
        {
          label: tx('Линия'),
          submenu: [
            { label: tx('Сплошная') + (!edge.style || edge.style === 'solid' ? ' ✓' : ''), run: () => setEdge(edge.id, { style: undefined }) },
            { label: tx('Пунктир') + (edge.style === 'dashed' ? ' ✓' : ''), run: () => setEdge(edge.id, { style: 'dashed' }) },
            { label: tx('Точки') + (edge.style === 'dotted' ? ' ✓' : ''), run: () => setEdge(edge.id, { style: 'dotted' }) },
          ],
        },
        colorMenu((c) => setEdge(edge.id, { color: c })),
        { label: edge.label ? tx('Изменить подпись') : tx('Добавить подпись'), icon: Pencil, run: () => setEditing(edge.id) },
        { separator: true },
      )
    }
    if (from) items.push({ label: tx("Перейти к «{0}»", nodeTitle(doc, from)), run: () => zoomTo([from]) })
    if (to) items.push({ label: tx("Перейти к «{0}»", nodeTitle(doc, to)), run: () => zoomTo([to]) })
    if (!ro) items.push({ separator: true }, { label: tx('Удалить связь'), icon: Trash2, danger: true, run: () => removeIds(new Set(), edge.id) })
    showContextMenu(e, items)
  }
  const openCanvasMenu = (t: HTMLElement, atPos: { clientX: number; clientY: number; preventDefault?: () => void }) => {
    if (t.closest('textarea, input, select, .cv-toolbar, .cv-popover')) return
    const nodeEl = t.closest<HTMLElement>('[data-node]')
    const edgeEl = t.closest<SVGElement | HTMLElement>('[data-edge]')
    if (edgeEl) {
      const edge = edges.get(edgeEl.dataset.edge!)
      if (!edge) return
      setEdgeSel(edge.id)
      setSelected(new Set())
      return edgeMenu(atPos, edge)
    }
    const n = nodeEl ? nodes.get(nodeEl.dataset.node!) : undefined
    if (n) return nodeMenu(atPos, n)
    const at = toWorld(atPos.clientX, atPos.clientY)
    showContextMenu(atPos, [
      ...(ro ? [] : [{ label: tx('Текстовая карточка здесь'), icon: StickyNote, run: () => addText(at) }, { label: tx('Пресет здесь'), icon: LayoutTemplate, submenu: presetMenu(at) }, { separator: true } as const]),
      { label: tx('Показать всё'), hotkey: 'Shift+1', run: fit },
    ])
  }
  // Right button: a drag pans (see onPointerDown), a click without movement opens the menu.
  const rmbPanned = useRef(false)
  const onContextMenu = (e: React.MouseEvent) => {
    if (rmbPanned.current) {
      rmbPanned.current = false
      e.preventDefault()
      return
    }
    openCanvasMenu(e.target as HTMLElement, e)
  }
  const menuAt = (e: React.MouseEvent, items: MenuItem[]) => {
    const r = e.currentTarget.getBoundingClientRect()
    showContextMenu({ clientX: r.left, clientY: r.bottom + 6 }, items)
  }
  const groupsMenu = (): MenuItem[] => {
    const groups = sortedNodes(doc).filter((n) => n.type === 'group')
    return groups.length ? groups.map((g) => ({ label: g.label || tx('Группа'), icon: Group, run: () => (zoomTo([g]), setSelected(new Set([g.id]))) })) : [{ label: tx('Групп нет'), disabled: true, run: () => {} }]
  }
  const linksMenu = (): MenuItem[] => {
    const seen = new Set<string>()
    const items: MenuItem[] = []
    const add = (key: string, label: string, icon: IconNode, run: () => void) => {
      if (seen.has(key)) return
      seen.add(key)
      items.push({ label, icon, run })
    }
    for (const n of sortedNodes(doc)) {
      if (n.type === 'file' && n.file) add(`f:${n.file}`, displayName(n.file) + (n.subpath ?? ''), FileText, () => openNode(n))
      if (n.type === 'link' && n.url) add(`u:${n.url}`, n.url, Globe, () => window.open(n.url))
      if (n.type === 'text') {
        const txt = nodeText(doc, n)
        if (txt) {
          for (const t of linkTargets(txt)) add(`l:${t}`, t, Link2, () => open(t))
          for (const m of txt.matchAll(/https?:\/\/[^\s<>()[\]"']+/g)) add(`u:${m[0]}`, m[0], Globe, () => window.open(m[0]))
        }
      }
    }
    return items.length ? items : [{ label: tx('Ссылок нет'), disabled: true, run: () => {} }]
  }

  // --- export ---
  const exportPng = async (o: { area: 'all' | 'visible'; scale: number; hideText: boolean }) => {
    const el = box.current!
    const world = el.querySelector<HTMLElement>('.cv-world')!
    const all = [...nodes.values()]
    setPopover(null)
    flushSync(() => setExporting(true)) // every card's content, not only those on screen
    await imagesLoaded(world)
    el.classList.add('cv-exporting')
    el.classList.toggle('cv-hide-text', o.hideText)
    const restoreImages = await inlineLocalImages(world)
    const restoreSvg = inlineSvgStyles(world)
    const restore = () => (restoreSvg(), restoreImages())
    try {
      const options = {
        backgroundColor: getComputedStyle(el).backgroundColor,
        pixelRatio: o.scale,
        imagePlaceholder: BLANK_PNG,
        filter: (n: HTMLElement) => !(n instanceof HTMLIFrameElement) && n.tagName !== 'WEBVIEW' && !n.classList?.contains('cv-toolbar') && !n.classList?.contains('cv-popover') && !n.classList?.contains('cv-cursor'),
      }
      let blob: Blob | null
      if (o.area === 'all' && all.length) {
        const b = bounds(all), pad = 40
        blob = await toBlob(world, { ...options, width: b.x1 - b.x0 + 2 * pad, height: b.y1 - b.y0 + 2 * pad, style: { transform: `translate(${pad - b.x0}px, ${pad - b.y0}px)` } })
      } else blob = await toBlob(el, options)
      if (blob) downloadBlob(blob, `${displayName(ownPath || tx('Холст'))}.png`)
    } catch (err) {
      notify(tx("Не удалось сохранить PNG: {0}", (err as Error).message ?? err))
    } finally {
      restore()
      el.classList.remove('cv-exporting', 'cv-hide-text')
      setExporting(false)
    }
  }

  // --- pointer (mouse + touch pinch-zoom / pan / long-press) ---
  const cancelLongPress = () => {
    clearTimeout(longPressTimer.current)
    longPressTimer.current = undefined
    longPressStart.current = null
  }
  const localPt = (clientX: number, clientY: number): Point => {
    const r = box.current!.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top }
  }
  const onPointerDown = (e: ReactPointerEvent) => {
    const t = e.target as HTMLElement
    if ((e.button === 2 && e.pointerType !== 'mouse') || t.closest('.cv-toolbar, .cv-popover, .cv-cm, .cv-file-edit, textarea, input, select, button, a, audio, video, iframe, webview')) return
    box.current!.focus({ preventScroll: true })
    setPopover(null)

    if (e.pointerType === 'touch') {
      touchPts.current.set(e.pointerId, localPt(e.clientX, e.clientY))
      if (touchPts.current.size >= 2) {
        cancelLongPress()
        drag.current = null
        const entries = [...touchPts.current.entries()]
        pinch.current = { ids: [entries[0][0], entries[1][0]], a0: entries[0][1], b0: entries[1][1], from: vpRef.current }
        const onPinchMove = (ev: PointerEvent) => {
          if (!touchPts.current.has(ev.pointerId)) return
          touchPts.current.set(ev.pointerId, localPt(ev.clientX, ev.clientY))
          const pin = pinch.current
          if (!pin) return
          const a1 = touchPts.current.get(pin.ids[0])
          const b1 = touchPts.current.get(pin.ids[1])
          if (a1 && b1) setVp(pinchViewport(pin.from, pin.a0, pin.b0, a1, b1))
        }
        const onPinchUp = (ev: PointerEvent) => {
          touchPts.current.delete(ev.pointerId)
          if (touchPts.current.size < 2) {
            pinch.current = null
            if (touchPts.current.size === 0) {
              removeEventListener('pointermove', onPinchMove)
              removeEventListener('pointerup', onPinchUp)
              removeEventListener('pointercancel', onPinchUp)
            }
          }
        }
        addEventListener('pointermove', onPinchMove)
        addEventListener('pointerup', onPinchUp)
        addEventListener('pointercancel', onPinchUp)
        return
      }
      // Single touch: long-press opens the node/edge/canvas action sheet.
      longPressStart.current = { x: e.clientX, y: e.clientY }
      const targetEl = t
      const cx = e.clientX, cy = e.clientY
      clearTimeout(longPressTimer.current)
      longPressTimer.current = setTimeout(() => {
        if (!longPressStart.current || pinch.current) return
        cancelLongPress()
        drag.current = null
        openCanvasMenu(targetEl, { clientX: cx, clientY: cy })
      }, 500)
    }

    const p = toWorld(e.clientX, e.clientY)
    const nodeEl = t.closest<HTMLElement>('[data-node]')
    const edgeEl = t.closest<SVGElement>('[data-edge]')
    undo.stopCapturing() // one drag = one undo step
    if (e.button === 1 || e.button === 2 || space.current) {
      e.preventDefault() // no autoscroll on the middle button
      rmbPanned.current = false // a pan released outside the window left no contextmenu to swallow
      drag.current = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, from: vpRef.current, moved: false, clear: false, rmb: e.button === 2 }
    } else if (t.dataset.reconnect && !ro) {
      drag.current = { kind: 'reconnect', edge: t.dataset.eid!, end: t.dataset.reconnect as 'from' | 'to', at: p }
    } else if (t.dataset.side && nodeEl && !ro) {
      drag.current = { kind: 'connect', from: nodeEl.dataset.node!, side: t.dataset.side as Side, at: p }
    } else if (t.classList.contains('cv-resize') && nodeEl && !ro) {
      const n = nodes.get(nodeEl.dataset.node!)!
      drag.current = { kind: 'resize', id: n.id, start: p, w: n.width, h: n.height }
    } else if (nodeEl && e.button === 0 && multi) {
      setSelected(toggle(selected, nodeEl.dataset.node!))
      setEdgeSel(null)
      return
    } else if (nodeEl && e.button === 0 && !e.shiftKey && !selected.has(nodeEl.dataset.node!) && !t.closest('.cv-nodrag')) {
      // Only a selected card moves: dragging another one moves the view, a tap selects it.
      drag.current = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, from: vpRef.current, moved: false, clear: false, select: nodeEl.dataset.node! }
    } else if (nodeEl && e.button === 0) {
      const nid = nodeEl.dataset.node!
      let sel = selected
      if (e.shiftKey) sel = toggle(selected, nid)
      else if (!selected.has(nid)) sel = new Set([nid])
      setSelected(sel)
      setEdgeSel(null)
      if (ro || t.closest('.cv-nodrag')) return
      let moving = withGroupContents(nodes, sel)
      if (e.altKey) {
        const copy = duplicate(moving, sel)
        moving = copy.list
        setSelected(copy.sel)
      }
      const b = bounds(moving)
      drag.current = { kind: 'move', start: p, orig: new Map(moving.map((n) => [n.id, { x: n.x, y: n.y }])), box: { x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 } }
    } else if (edgeEl) {
      setEdgeSel(edgeEl.dataset.edge!)
      setSelected(new Set())
      return
    } else if ((e.shiftKey || multi) && e.button === 0) {
      drag.current = { kind: 'box', start: p, at: p, add: multi }
    } else {
      drag.current = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, from: vpRef.current, moved: false, clear: true }
    }
    // Window listeners rather than pointer capture: capture would retarget the click / double-click that follows.
    const pointerId = e.pointerId
    const up = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') touchPts.current.delete(ev.pointerId)
      if (ev.pointerId !== pointerId) return
      cancelLongPress()
      removeEventListener('pointermove', onSingleMove)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
      dragEnd(ev)
    }
    const onSingleMove = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch' && touchPts.current.has(ev.pointerId)) {
        touchPts.current.set(ev.pointerId, localPt(ev.clientX, ev.clientY))
      }
      if (pinch.current || ev.pointerId !== pointerId) return
      if (longPressStart.current && Math.hypot(ev.clientX - longPressStart.current.x, ev.clientY - longPressStart.current.y) > 8) {
        cancelLongPress()
      }
      if (ev.pointerType === 'touch' && longPressStart.current) return // wait until movement exceeds slop so long-press doesn't nudge cards
      dragMove(ev)
    }
    addEventListener('pointermove', onSingleMove)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
  }

  const snapping = () => !space.current && (settings.snapGrid || settings.snapObjects)
  const dragMove = (e: PointerEvent) => {
    const p = toWorld(e.clientX, e.clientY)
    const d = drag.current
    if (!d) return
    if (d.kind === 'pan') {
      d.moved ||= Math.abs(e.clientX - d.start.x) + Math.abs(e.clientY - d.start.y) > 3
      setVp({ ...d.from, x: d.from.x + e.clientX - d.start.x, y: d.from.y + e.clientY - d.start.y })
    } else if (d.kind === 'move') {
      let dx = p.x - d.start.x, dy = p.y - d.start.y
      const lock = () => (Math.abs(p.x - d.start.x) > Math.abs(p.y - d.start.y) ? (dy = 0) : (dx = 0))
      if (e.shiftKey) lock() // Shift: along one axis
      if (snapping()) {
        const others = [...nodes.values()].filter((n) => !d.orig.has(n.id))
        const s = snap({ ...d.box, x: d.box.x + dx, y: d.box.y + dy }, others, { grid: settings.snapGrid ? settings.gridSize : undefined, objects: settings.snapObjects, threshold: 8 / vpRef.current.zoom })
        dx = s.x - d.box.x
        dy = s.y - d.box.y
        if (e.shiftKey) lock()
      }
      dx = Math.round(dx)
      dy = Math.round(dy)
      doc.transact(() => {
        for (const [nid, o] of d.orig) update(nid, { x: o.x + dx, y: o.y + dy })
      })
    } else if (d.kind === 'resize') {
      const n = nodes.get(d.id)
      if (!n) return
      let w = d.w + p.x - d.start.x, h = d.h + p.y - d.start.y
      if (settings.snapGrid && !space.current) {
        const g = settings.gridSize
        w = Math.round((n.x + w) / g) * g - n.x
        h = Math.round((n.y + h) / g) * g - n.y
      }
      w = Math.max(60, Math.round(w))
      // a screen frame keeps its ratio (the width leads); Shift frees it for this drag
      h = n.aspect && !e.shiftKey ? Math.round(w / ASPECT[n.aspect]) : Math.max(40, Math.round(h))
      update(d.id, { width: w, height: h })
    } else {
      d.at = p
      redraw()
    }
  }

  const dragEnd = (e: PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.kind === 'pan' && d.rmb && d.moved) rmbPanned.current = true // the contextmenu that follows the release is swallowed
    if (d.kind === 'pan' && !d.moved && d.select) {
      setSelected(new Set([d.select]))
      setEdgeSel(null)
    } else if (d.kind === 'pan' && !d.moved && d.clear) {
      setSelected(new Set())
      setEdgeSel(null)
    } else if (d.kind === 'box') {
      const x0 = Math.min(d.start.x, d.at.x), x1 = Math.max(d.start.x, d.at.x), y0 = Math.min(d.start.y, d.at.y), y1 = Math.max(d.start.y, d.at.y)
      const inside = [...nodes.values()].filter((n) => n.x >= x0 && n.y >= y0 && n.x + n.width <= x1 && n.y + n.height <= y1).map((n) => n.id)
      setSelected(new Set([...(d.add ? selected : []), ...inside]))
      redraw()
    } else if (d.kind === 'reconnect') {
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node]')?.dataset.node
      const edge = edges.get(d.edge)
      const to = target ? nodes.get(target) : undefined
      const other = edge && nodes.get(d.end === 'from' ? edge.toNode : edge.fromNode)
      if (edge && to && other && to.id !== other.id) {
        const side = nearestSide(to, d.at)
        setEdge(edge.id, d.end === 'from' ? { fromNode: to.id, fromSide: side } : { toNode: to.id, toSide: side })
      }
      redraw()
    } else if (d.kind === 'connect') {
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-node]')?.dataset.node
      const from = nodes.get(d.from)
      // back onto the card it started from: a loop (state machines), unless the pointer never left the handle
      if (!from || (target === d.from && Math.hypot(d.at.x - anchor(from, d.side).x, d.at.y - anchor(from, d.side).y) < 30)) return redraw()
      undo.stopCapturing()
      doc.transact(() => {
        let to = target ? nodes.get(target) : undefined
        if (!to && Math.hypot(d.at.x - anchor(from, d.side).x, d.at.y - anchor(from, d.side).y) > 30) {
          // dropped on empty space: a new card there, as in Obsidian
          const nid = newId()
          to = { id: nid, type: 'text', x: Math.round(d.at.x - 125), y: Math.round(d.at.y - 30), width: 250, height: 60, z: maxZ() + 1 }
          nodes.set(nid, to)
          startEditing(nid)
        }
        if (to) {
          const eid = newId()
          edges.set(eid, { id: eid, fromNode: from.id, fromSide: d.side, toNode: to.id, toSide: to.id === from.id ? d.side : nearestSide(to, anchor(from, d.side)) })
        }
      })
      redraw()
    }
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    if (t.closest('.cv-toolbar, .cv-popover, .cv-nodrag, .cv-web-head, textarea, input, select, button')) return
    const nodeEl = t.closest<HTMLElement>('[data-node]')
    const edgeEl = t.closest<SVGElement>('[data-edge]')
    if (edgeEl) return ro ? undefined : setEditing(edgeEl.dataset.edge!)
    if (!nodeEl) return ro ? undefined : addText(toWorld(e.clientX, e.clientY))
    const n = nodes.get(nodeEl.dataset.node!)!
    if (n.type === 'file' && !ro && n.file?.endsWith('.md') && !n.subpath && vault.resolve(n.file)) setEditing(n.id)
    else if (n.type === 'file') openNode(n)
    else if (!ro && (n.type === 'text' || (n.type === 'group' && t.closest('.cv-group-label')))) startEditing(n.id)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing || (e.target as HTMLElement).closest('textarea, input, select')) return
    const mod = e.ctrlKey || e.metaKey
    let done = true
    if (e.code === 'Space') {
      // held for panning (tracked on the window); here only keep the page from scrolling
    } else if (!ro && (e.key === 'Delete' || e.key === 'Backspace')) removeSelected()
    else if (!ro && mod && e.code === 'KeyZ') e.shiftKey ? undo.redo() : undo.undo()
    else if (!ro && mod && e.code === 'KeyY') undo.redo()
    else if (mod && e.code === 'KeyA') setSelected(new Set(nodes.keys()))
    else if (mod && e.code === 'KeyC' && selected.size) void navigator.clipboard.writeText(JSON.stringify(copyOf(selected)))
    else if (mod && e.code === 'KeyX' && selected.size && !ro) void navigator.clipboard.writeText(JSON.stringify(copyOf(selected))).then(() => removeSelected())
    else if (mod && e.code === 'KeyV' && !ro) void navigator.clipboard.readText().then(paste)
    else if (mod && e.code === 'KeyF') setPopover('find')
    else if (e.shiftKey && e.code === 'Digit1') fit()
    else if (e.shiftKey && e.code === 'Digit2') zoomTo(nodesOf(selected))
    else if (e.key === 'Escape') (setSelected(new Set()), setEdgeSel(null), setPopover(null))
    else done = false
    if (done) e.preventDefault()
  }
  const nodesOf = (ids: Set<string>) => [...ids].map((s) => nodes.get(s)).filter((n): n is CanvasNode => !!n)

  /** The cards (with a group's contents) and the arrows between them, as JSON Canvas: other canvases and Obsidian paste it. */
  const copyOf = (ids: Set<string>) => {
    const list = withGroupContents(nodes, ids)
    const inside = new Set(list.map((n) => n.id))
    return {
      nodes: list.map((node) => {
        const { z: _z, text: _t, ...rest } = node
        return node.type === 'text' ? { ...rest, text: nodeText(doc, node) } : rest
      }),
      edges: [...edges.values()].filter((e) => inside.has(e.fromNode) && inside.has(e.toNode)),
    }
  }
  /** Ctrl+V: copied cards (JSON Canvas) at the centre of the view, a web address as a web card, other text as a text card. */
  const paste = (text: string) => {
    const c = centre()
    let data: { nodes?: CanvasNode[]; edges?: CanvasEdge[] } | null = null
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
    if (data && Array.isArray(data.nodes) && data.nodes.length) {
      const src = data.nodes.filter((n) => n && typeof n.x === 'number' && typeof n.y === 'number' && typeof n.width === 'number' && typeof n.height === 'number')
      const b = bounds(src)
      const dx = Math.round(c.x - (b.x0 + b.x1) / 2), dy = Math.round(c.y - (b.y0 + b.y1) / 2)
      const ids = new Map<string, string>()
      undo.stopCapturing()
      doc.transact(() => {
        let z = maxZ()
        for (const n of src) {
          const nid = newId()
          ids.set(n.id, nid)
          const { text: cardTxt, ...rest } = n
          nodes.set(nid, clean({ ...rest, id: nid, x: n.x + dx, y: n.y + dy, z: ++z }))
          if (n.type === 'text' && typeof cardTxt === 'string' && cardTxt) setCardText(doc, nid, cardTxt)
        }
        for (const e of data!.edges ?? []) {
          if (!ids.has(e.fromNode) || !ids.has(e.toNode)) continue
          const eid = newId()
          edges.set(eid, clean({ ...e, id: eid, fromNode: ids.get(e.fromNode)!, toNode: ids.get(e.toNode)! }))
        }
      })
      setSelected(new Set(ids.values()))
      return
    }
    const t = text.trim()
    if (!t) return
    if (/^https?:\/\/\S+$/i.test(t)) return addWeb(t)
    const nid = newId()
    undo.stopCapturing()
    doc.transact(() => {
      nodes.set(nid, { id: nid, type: 'text', x: Math.round(c.x - 125), y: Math.round(c.y - 30), width: 250, height: 60, z: maxZ() + 1 })
      setCardText(doc, nid, t)
    })
    setSelected(new Set([nid]))
    setEdgeSel(null)
  }

  // Notes from the file tree and files from the computer become file cards.
  const onDragOver = (e: React.DragEvent) => {
    if (!ro && (e.dataTransfer.types.includes(DRAG) || e.dataTransfer.types.includes(DRAG_ITEMS) || e.dataTransfer.types.includes('Files'))) e.preventDefault()
  }
  const onDrop = async (e: React.DragEvent) => {
    if (ro) return
    e.preventDefault()
    const at = toWorld(e.clientX, e.clientY)
    const fromTree = draggedKeys(e)
    if (fromTree) {
      for (const key of fromTree) {
        if (key.endsWith('/')) await addFolder(key.replace(/\/+$/, ''))
        else {
          const entry = vault.entry(key)
          if (entry && key !== id) addFile(entry.path, at)
          at.x += 30
          at.y += 30
        }
      }
      return
    }
    for (const file of [...e.dataTransfer.files]) {
      const name = await vault.saveAttachment(file.name, new Uint8Array(await file.arrayBuffer()))
      const fid = name ? vault.resolve(name) : undefined
      if (fid) addFile(vault.entry(fid)!.path, at)
      at.x += 30
      at.y += 30
    }
  }

  // Stable, so cards don't re-render their markdown on every pan / drag frame.
  // shortcut: ![[embeds]] inside a card refresh when the card's own text changes, not when the embedded note does; key on a content version if that matters.
  const embed = useCallback<EmbedSource>((target) => vault.embedSource(target), [vault])
  const setSubpath = useCallback((nid: string, s: string | undefined) => {
    undo.stopCapturing()
    const n = nodes.get(nid)
    if (n) nodes.set(nid, clean({ ...n, subpath: s }))
  }, [nodes, undo])
  const list = sortedNodes(doc)
  const byId = new Map(list.map((n) => [n.id, n]))
  const slots = edgeSlots([...edges.values()]) // parallel / opposite edges between two cards spread apart
  const d = drag.current
  const cursors = [...awareness.getStates()].filter(([cid, s]) => cid !== awareness.clientID && s.canvas?.doc === id && s.user)
  const colorTarget = !ro && (selected.size > 0 || edgeSel)
  // Only cards near the screen mount their content: iOS WebKit kills the page when a whole canvas of cards, media and PDFs is composited at once.
  const view = exporting && list.length ? padded(bounds(list), 400) : visibleWorld(box.current, vp)
  const lite = vp.zoom < LITE_ZOOM && COARSE && !exporting
  const live = (n: CanvasNode) =>
    exporting || selected.has(n.id) || editing === n.id || (!!view && !lite && n.x < view.x1 && n.x + n.width > view.x0 && n.y < view.y1 && n.y + n.height > view.y0)

  return (
    <div
      className={`canvas${ro ? ' cv-readonly' : ''}`}
      ref={box}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => shareCursor(toWorld(e.clientX, e.clientY))}
      onPointerLeave={() => shareCursor(null)}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDrop={(e) => void onDrop(e)}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link')
        if (link?.dataset.target) open(link.dataset.target)
        const ext = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="http"]')
        if (ext) {
          e.preventDefault()
          window.open(ext.href)
        }
      }}
      style={gridStyle(vp, settings.gridSize)}
    >
      <div className="cv-world" ref={world} style={{ transform: worldTransform(vp) }}>
        {list.map((n) => (
          <div
            key={n.id}
            data-node={n.id}
            className={`cv-node cv-${n.type}${selected.has(n.id) ? ' selected' : ''}${selected.size === 1 && selected.has(n.id) ? ' cv-solo' : ''}${n.color ? ' colored' : ''}${n.type === 'file' && n.file?.endsWith('.base') ? ' cv-base' : ''}`}
            style={{ left: n.x, top: n.y, width: n.width, height: n.height, '--c': colorOf(n.color), ...groupBackground(n) } as React.CSSProperties}
          >
            {n.type === 'group' &&
              (editing === n.id ? (
                <input className="cv-group-label" autoFocus defaultValue={n.label ?? ''} onBlur={(e) => (update(n.id, { label: e.target.value }), setEditing(null))} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
              ) : (
                <div className="cv-group-label">{n.label || tx('Группа')}</div>
              ))}
            {n.type !== 'group' && !live(n) ? (
              <div className="cv-lite">{n.type === 'file' ? displayName(n.file ?? '') : n.type === 'link' ? n.url : ''}</div>
            ) : <>
            {n.type === 'text' &&
              (editing === n.id && !ro ? (
                <CardEditor key={n.id} ytext={cardText(doc, n.id)} awareness={awareness} onDone={() => setEditing(null)} hint={tx('Markdown, [[ссылки]]…')} />
              ) : (
                <Markdown text={nodeText(doc, n)} embed={embed} />
              ))}
            {n.type === 'file' && editing === n.id && !ro && vault.resolve(n.file ?? '') ? (
              <NoteCardEditor fid={vault.resolve(n.file ?? '')!} vault={vault} host={host} onDone={() => setEditing(null)} />
            ) : n.type === 'file' && <FileCard node={n} vault={vault} embed={embed} open={open} openFile={openFile} setSubpath={ro ? undefined : setSubpath} />}
            {n.type === 'link' && <WebCard url={n.url ?? ''} />}
            </>}
            {SIDES.map((s) => <span key={s} className={`cv-handle ${s}`} data-side={s} />)}
            <span className="cv-resize" />
          </div>
        ))}
        <svg
          className="cv-edges"
          {...(view
            ? { style: { left: view.x0, top: view.y0, width: view.x1 - view.x0, height: view.y1 - view.y0 }, viewBox: `${view.x0} ${view.y0} ${view.x1 - view.x0} ${view.y1 - view.y0}` }
            : { width: 0, height: 0 })}
        >
          {[...edges.values()].map((e) => {
            const slot = slots.get(e.id) ?? ONE_SLOT
            return <Edge key={e.id} edge={e} from={byId.get(e.fromNode)} to={byId.get(e.toNode)} selected={edgeSel === e.id} slotIndex={slot.index} slotCount={slot.count} />
          })}
          {d?.kind === 'reconnect' && (() => {
            const e = edges.get(d.edge)
            const fixed = e && byId.get(d.end === 'from' ? e.toNode : e.fromNode)
            if (!e || !fixed) return null
            const side = (d.end === 'from' ? e.toSide : e.fromSide) ?? nearestSide(fixed, d.at)
            return <path className="cv-edge ghost" d={curve(anchor(fixed, side), side, d.at, oppositeOf(side, anchor(fixed, side), d.at))} />
          })()}
          {d?.kind === 'connect' && byId.get(d.from) && (
            <path className="cv-edge ghost" d={curve(anchor(byId.get(d.from)!, d.side), d.side, d.at, oppositeOf(d.side, anchor(byId.get(d.from)!, d.side), d.at))} />
          )}
        </svg>
        {[...edges.values()].map((e) => {
          const from = byId.get(e.fromNode), to = byId.get(e.toNode)
          if (!from || !to || (!e.label && editing !== e.id)) return null
          const m = edgeGeometry(e, from, to, slots.get(e.id)).mid
          return editing === e.id ? (
            <input key={e.id} className="cv-edge-label" style={{ left: m.x, top: m.y }} autoFocus defaultValue={e.label ?? ''} onBlur={(ev) => (setEdge(e.id, { label: ev.target.value || undefined }), setEditing(null))} onKeyDown={(ev) => ev.key === 'Enter' && ev.currentTarget.blur()} />
          ) : (
            <div key={e.id} className="cv-edge-label" style={{ left: m.x, top: m.y }} data-edge={e.id}>{e.label}</div>
          )
        })}
        {d?.kind === 'box' && (
          <div className="cv-box" style={{ left: Math.min(d.start.x, d.at.x), top: Math.min(d.start.y, d.at.y), width: Math.abs(d.at.x - d.start.x), height: Math.abs(d.at.y - d.start.y) }} />
        )}
        {cursors.map(([cid, s]) => (
          <div key={cid} className="cv-cursor" style={{ left: s.canvas.x, top: s.canvas.y, '--c': s.user.color, transform: `scale(${1 / vp.zoom})` } as React.CSSProperties}>
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M1 1l5 14 2-6 6-2z" /></svg>
            <span>{s.user.name}</span>
          </div>
        ))}
      </div>

      <div className="cv-toolbar">
        {!ro && (
          <>
            <button title={tx("Текстовая карточка (или двойной щелчок по холсту)")} aria-label={tx("Текстовая карточка")} onClick={() => addText(centre())}><Icon icon={StickyNote} /></button>
            <button title={tx("Заметка или файл из хранилища (или перетащите из дерева)")} aria-label={tx("Заметка или файл")} onClick={() => setPick({ placeholder: tx('Заметка или файл для карточки…'), items: fileItems(), onPick: (item) => addFile(vault.entry(item.id)!.path, centre()) })}><Icon icon={FileText} /></button>
            <button className={popover === 'web' ? 'is-on' : undefined} title={tx("Веб-страница")} aria-label={tx("Веб-страница")} onClick={() => setPopover(popover === 'web' ? null : 'web')}><Icon icon={Globe} /></button>
            <button title={tx("Добавить папку: карточки всех её файлов")} aria-label={tx("Добавить папку")} onClick={() => setPick({ placeholder: tx('Папка: все её файлы станут карточками…'), items: folderItems(vault), onPick: (item) => addFolder(item.id) })}><Icon icon={Folder} /></button>
            <button title={tx("Группа (вокруг выделенного)")} aria-label={tx("Группа")} onClick={addGroup}><Icon icon={BoxSelect} /></button>
            <button className={multi ? 'is-on' : undefined} aria-pressed={multi} title={tx('Выделение: касание добавляет карточку, протяжка — рамка (на компьютере — Shift)')} aria-label={tx('Режим выделения')} onClick={() => setMulti(!multi)}><Icon icon={SquareDashedMousePointer} /></button>
            <button title={tx('Пресеты: экран UI, состояние FSM, диалог, событие')} aria-label={tx('Пресеты карточек')} onClick={(e) => menuAt(e, presetMenu(centre()))}><Icon icon={LayoutTemplate} /></button>
          </>
        )}
        {colorTarget && (
          <>
            <span className="cv-sep" />
            <button className="cv-swatch none" title={tx("Без цвета")} aria-label={tx("Без цвета")} onClick={() => setColor(undefined)} />
            {Object.entries(CANVAS_COLORS).map(([k, c]) => (
              <button key={k} className="cv-swatch" style={{ background: c }} title={COLOR_NAMES[k]} aria-label={COLOR_NAMES[k]} onClick={() => setColor(k)} />
            ))}
            <label className="cv-swatch cv-hex" title={tx("Свой цвет")} aria-label={tx("Свой цвет")}>
              <input type="color" value={hexOf([...selected].map((s) => nodes.get(s)?.color)[0] ?? (edgeSel ? edges.get(edgeSel)?.color : undefined))} onChange={(e) => setColor(e.target.value)} />
            </label>
            {selected.size === 1 && (() => {
              const solo = nodes.get([...selected][0])
              if (!solo || (solo.type !== 'text' && solo.type !== 'group' && !(solo.type === 'file' && solo.file?.endsWith('.md')))) return null
              return <button title={tx('Изменить')} aria-label={tx('Изменить')} onClick={() => startEditing(solo.id)}><Icon icon={Pencil} /></button>
            })()}
            {selected.size > 1 && <button title={tx("Выровнять и расположить")} aria-label={tx("Выровнять и расположить")} onClick={(e) => menuAt(e, arrangeMenu(selected))}><Icon icon={LayoutDashboard} /></button>}
            <button title={tx("Удалить (Delete)")} aria-label={tx("Удалить")} onClick={removeSelected}><Icon icon={Trash2} /></button>
          </>
        )}
        {!ro && (
          <>
            <span className="cv-sep" />
            <button title={tx("Отменить (Ctrl+Z)")} aria-label={tx("Отменить")} onClick={() => undo.undo()}><Icon icon={Undo2} /></button>
            <button title={tx("Повторить (Ctrl+Shift+Z)")} aria-label={tx("Повторить")} onClick={() => undo.redo()}><Icon icon={Redo2} /></button>
          </>
        )}
        <span className="cv-sep" />
        <button className={popover === 'find' ? 'is-on' : undefined} title={tx("Найти на холсте (Ctrl+F)")} aria-label={tx("Найти на холсте")} onClick={() => setPopover(popover === 'find' ? null : 'find')}><Icon icon={Search} /></button>
        <button className={popover === 'props' ? 'is-on' : undefined} title={tx("Свойства холста")} aria-label={tx("Свойства холста")} onClick={() => setPopover(popover === 'props' ? null : 'props')}><Icon icon={Tags} /></button>
        <button title={tx("Перейти к группе")} aria-label={tx("Перейти к группе")} onClick={(e) => menuAt(e, groupsMenu())}><Icon icon={Group} /></button>
        <button title={tx("Исходящие ссылки холста")} aria-label={tx("Исходящие ссылки")} onClick={(e) => menuAt(e, linksMenu())}><Icon icon={Link2} /></button>
        <button className={popover === 'export' ? 'is-on' : undefined} title={tx("Сохранить как картинку (PNG)")} aria-label={tx("Сохранить как PNG")} onClick={() => setPopover(popover === 'export' ? null : 'export')}><Icon icon={ImageDown} /></button>
        <button className={popover === 'settings' ? 'is-on' : undefined} title={tx("Настройки холста")} aria-label={tx("Настройки холста")} onClick={() => setPopover(popover === 'settings' ? null : 'settings')}><Icon icon={Settings2} /></button>
        {ro && <button className="is-on" title={tx("Только чтение — нажмите, чтобы разрешить правку")} aria-label={tx("Только чтение")} onClick={() => (localStorage.removeItem(roKey), setRo(false))}><Icon icon={Lock} /></button>}
        <span className="cv-sep" />
        <button title={tx("Уменьшить (Ctrl+колесо)")} aria-label={tx("Уменьшить")} onClick={() => zoomBy(box.current!, vpRef.current, setVp, 1 / 1.25)}><Icon icon={Minus} /></button>
        <span className="cv-zoom">{Math.round(vp.zoom * 100)}%</span>
        <button title={tx("Увеличить (Ctrl+колесо)")} aria-label={tx("Увеличить")} onClick={() => zoomBy(box.current!, vpRef.current, setVp, 1.25)}><Icon icon={Plus} /></button>
        <button title={tx("Показать всё (Shift+1)")} aria-label={tx("Показать всё")} onClick={fit}><Icon icon={Maximize} /></button>
      </div>

      {popover === 'web' && <WebPopover onAdd={addWeb} />}
      {popover === 'find' && <FindPopover doc={doc} nodes={list} vault={vault} onShow={(n) => (zoomTo([n]), setSelected(new Set([n.id])))} onClose={() => (setPopover(null), box.current?.focus())} />}
      {popover === 'props' && <CanvasPropsPopover doc={doc} readOnly={ro} />}
      {popover === 'export' && <ExportPopover onExport={(o) => void exportPng(o)} />}
      {popover === 'settings' && (
        <div className="cv-popover">
          <label><input type="checkbox" checked={settings.snapGrid} onChange={(e) => setSettings({ snapGrid: e.target.checked })} />{tx(" Привязка к сетке")}</label>
          <label className="cv-indent">{tx("Шаг сетки ")}<input type="number" min={5} max={200} value={settings.gridSize} onChange={(e) => Number(e.target.value) >= 5 && setSettings({ gridSize: Math.round(Number(e.target.value)) })} /> px</label>
          <label><input type="checkbox" checked={settings.snapObjects} onChange={(e) => setSettings({ snapObjects: e.target.checked })} />{tx(" Привязка к другим карточкам")}</label>
          <label>
            <input type="checkbox" checked={ro} onChange={(e) => (e.target.checked ? localStorage.setItem(roKey, '1') : localStorage.removeItem(roKey), setRo(e.target.checked))} />{tx(" Только чтение (этот холст)")}
          </label>
          <p className="muted">{tx("Пробел при перетаскивании — без привязки. Пробел + мышь или средняя кнопка — двигать холст. Alt + перетаскивание — копия, Shift — по одной оси. Настройки личные.")}</p>
        </div>
      )}

      {pick && <Palette placeholder={pick.placeholder} items={pick.items} onPick={pick.onPick} onClose={() => setPick(null)} />}
    </div>
  )
}

function CanvasPropsPopover({ doc, readOnly }: { doc: Y.Doc; readOnly: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [tick, setTick] = useState(0)
  useDocVersion(doc)
  useEffect(() => onRenderChange(() => setTick((t) => t + 1)), [])
  const props = canvasProperties(doc)
  const yaml = stringifyPropsYaml(props)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const panel = renderProperties(yaml, (next) => !readOnly && setCanvasProperties(doc, parsePropsYaml(next)))
    if (panel) {
      if (readOnly) {
        for (const inp of panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) inp.disabled = true
      }
      el.replaceChildren(panel)
    }
  }, [doc, yaml, readOnly, tick])
  return <div className="cv-popover cv-props-popover" ref={host} />
}

function WebPopover({ onAdd }: { onAdd: (url: string) => void }) {
  const [url, setUrl] = useState('')
  return (
    <form className="cv-popover" onSubmit={(e) => (e.preventDefault(), url.trim() && onAdd(url))}>
      <label className="cv-col">{tx("Адрес веб-страницы")}
        <input autoFocus placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()} />
      </label>
      <button className="btn-primary" type="submit" disabled={!url.trim()}>{tx("Добавить")}</button>
    </form>
  )
}

function ExportPopover({ onExport }: { onExport: (o: { area: 'all' | 'visible'; scale: number; hideText: boolean }) => void }) {
  const [area, setArea] = useState<'all' | 'visible'>('all')
  const [scale, setScale] = useState(1)
  const [hideText, setHideText] = useState(false)
  return (
    <div className="cv-popover">
      <label><input type="radio" checked={area === 'all'} onChange={() => setArea('all')} />{tx(" Весь холст")}</label>
      <label><input type="radio" checked={area === 'visible'} onChange={() => setArea('visible')} />{tx(" Видимая часть")}</label>
      <label>{tx("Масштаб")}
        <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
          <option value={1}>1×</option>
          <option value={2}>2×</option>
        </select>
      </label>
      <label><input type="checkbox" checked={hideText} onChange={(e) => setHideText(e.target.checked)} />{tx(" Скрыть текст")}</label>
      <button className="btn-primary" onClick={() => onExport({ area, scale, hideText })}>{tx("Сохранить PNG")}</button>
    </div>
  )
}

function Markdown({ text, embed }: { text: string; embed: EmbedSource }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    el.current!.innerHTML = renderMarkdown(text)
    enhance(el.current!, embed)
  }, [text, embed])
  return <div className="cv-scroll markdown-body" ref={el} dir="auto" />
}

type FileCardProps = { node: CanvasNode; vault: Vault; embed: EmbedSource; open: (t: string) => void; openFile: (id: string) => void; setSubpath?: (id: string, s: string | undefined) => void }

/** A note (its text, or one section with #heading / #^block), a base (one of its views) or an attachment from the vault. */
const FileCard = memo(function FileCard({ node, vault, embed, open, openFile, setSubpath }: FileCardProps) {
  useSyncExternalStore(vault.subscribe, () => vault.version) // memo skips canvas redraws, so follow the note's own changes
  // JSON Canvas writes blocks as "#^id"; the vault's embeds read "Note^id"
  const src = vault.embedSource((node.file ?? '') + (node.subpath ?? ''))
  const media = useRef<HTMLDivElement>(null)
  const url = src && 'url' in src ? src.url : null
  useEffect(() => {
    if (url && src && 'media' in src) media.current?.replaceChildren(mediaElement(url, src.media))
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps
  if (src && 'widget' in src && src.widget.kind === 'base') return <BaseCard id={src.id} vault={vault} view={node.subpath?.replace(/^#/, '') || undefined} open={open} openFile={openFile} setSubpath={setSubpath && ((s) => setSubpath(node.id, s))} />
  if (src && 'widget' in src && src.widget.kind === 'pdf') {
    return (
      <>
        <div className="cv-file-name">{displayName(node.file ?? '')}{node.subpath ?? ''}</div>
        <div className="cv-nodrag cv-pdf-body"><PdfViewer path={src.widget.path} sub={src.widget.sub} embedded vault={vault} onOpenNote={openFile} /></div>
      </>
    )
  }
  const interactiveMedia = !!(src && 'media' in src && (src.media === 'audio' || src.media === 'video'))
  return (
    <>
      <div className="cv-file-name">{displayName(node.file ?? '')}{node.subpath ?? ''}</div>
      {!src ? <div className="cv-missing">{tx("Файл не найден")}</div> : 'markdown' in src ? <Markdown text={src.markdown} embed={embed} /> : 'widget' in src ? <div className="cv-missing">{tx("Холст: двойной щелчок — открыть")}</div> : <div className={`cv-media${interactiveMedia ? ' cv-nodrag' : ''}`} ref={media} />}
    </>
  )
})

/** A base card: the chosen view (stored in the card's subpath "#View") of a .base file. */
function BaseCard({ id, vault, view, open, openFile, setSubpath }: { id: string; vault: Vault; view?: string; open: (t: string) => void; openFile: (id: string) => void; setSubpath?: (s: string | undefined) => void }) {
  const doc = vault.doc(id)!
  useDocVersion(doc)
  const views = parseBase(doc.getText('text').toString()).config.views
  const path = vault.entry(id)?.path ?? ''
  return (
    <>
      <div className="cv-file-name cv-base-head">
        {displayName(path)}
        {setSubpath && views.length > 1 && (
          <select value={view ?? views[0].name} onChange={(e) => setSubpath(e.target.value === views[0].name ? undefined : `#${e.target.value}`)} title={tx("Вид базы")}>
            {views.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
          </select>
        )}
      </div>
      <div className="cv-nodrag cv-base-body">
        <BaseFile doc={doc} vault={vault} selfPath={path} fixedView={view ?? views[0]?.name} embedded open={open} openFile={openFile} />
      </div>
    </>
  )
}

/** A web page card: Electron <webview> on desktop; Frost-and-slate preview + Chrome Custom Tabs on Android. */
function WebCard({ url }: { url: string }) {
  const ok = /^https?:\/\//i.test(url)
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, '')
    } catch {
      return url
    }
  })()
  const openUrl = () => void (isAndroid() ? window.bedrock.openInBrowser(url) : window.open(url, '_blank', 'noopener,noreferrer'))
  if (isNonDesktop()) {
    return (
      <>
        <div className="cv-web-head">
          <Icon icon={Globe} size={13} />
          <span className="cv-web-url" title={url}>{host}</span>
        </div>
        {ok ? (
          <div className="cv-web-mobile cv-nodrag">
            <span className="cv-web-mobile-icon"><Icon icon={Globe} size={22} /></span>
            <div className="cv-web-mobile-host">{host}</div>
            <div className="cv-web-mobile-url muted">{url}</div>
            <button type="button" className="btn-primary" onClick={openUrl}>
              <Icon icon={ExternalLink} size={15} /> {tx('Открыть в браузере')}
            </button>
          </div>
        ) : (
          <div className="cv-missing">{tx("Неверный адрес")}</div>
        )}
      </>
    )
  }
  return (
    <>
      <div className="cv-web-head">
        <Icon icon={Globe} size={13} />
        <span className="cv-web-url" title={url}>{url}</span>
        <button onClick={openUrl}>{tx("Открыть в браузере")}</button>
      </div>
      {/* <webview>: pages that refuse frames still open; the main process strips its Node and preload */}
      {ok ? <webview className="cv-web-frame" src={url} partition="persist:webviewer" /> : <div className="cv-missing">{tx("Неверный адрес")}</div>}
    </>
  )
}

const Edge = memo(function Edge({ edge, from, to, selected, slotIndex, slotCount }: { edge: CanvasEdge; from?: CanvasNode; to?: CanvasNode; selected: boolean; slotIndex: number; slotCount: number }) {
  if (!from || !to) return null
  const { d, a, b, fs, ts } = edgeGeometry(edge, from, to, { index: slotIndex, count: slotCount })
  const color = colorOf(edge.color)
  return (
    <g className={`cv-edge-group${selected ? ' selected' : ''}`} style={color ? { color } : undefined}>
      <path className="cv-edge-hit" data-edge={edge.id} d={d} />
      <path className="cv-edge" d={d} strokeDasharray={dashOf(edge.style)} strokeLinecap={edge.style === 'dotted' ? 'round' : undefined} />
      {(edge.toEnd ?? 'arrow') === 'arrow' && <path className="cv-arrow" d={arrow(b, ts)} />}
      {edge.fromEnd === 'arrow' && <path className="cv-arrow" d={arrow(a, fs)} />}
      {selected && (
        <>
          <circle className="cv-end" data-reconnect="from" data-eid={edge.id} cx={a.x} cy={a.y} r={6} />
          <circle className="cv-end" data-reconnect="to" data-eid={edge.id} cx={b.x} cy={b.y} r={6} />
        </>
      )}
    </g>
  )
})

const nodeTitle = (doc: Y.Doc, n: CanvasNode) => {
  const s = n.type === 'text' ? nodeText(doc, n).split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') : n.type === 'file' ? displayName(n.file ?? '') : n.type === 'link' ? n.url : n.label || tx('Группа')
  return (s || tx('карточка')).slice(0, 40)
}

/** Folders of the vault for "add folder". */
function folderItems(vault: Vault): PaletteItem[] {
  const set = new Set<string>()
  for (const f of vault.allFiles()) {
    const parts = f.path.split('/')
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'))
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'ru')).map((p) => ({ id: p, label: p.split('/').pop()!, detail: p }))
}

/** Drops keys set to undefined, so the shared map and the file stay clean. */
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

// --- geometry ---

/** For the line being drawn: the side a card at `b` would be entered from. */
function oppositeOf(side: Side, a: Point, b: Point): Side {
  const dx = b.x - a.x, dy = b.y - a.y
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return side
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : dy > 0 ? 'top' : 'bottom'
}

const worldTransform = (v: Viewport) => `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`

/** The dot grid under the cards: follows the pan, and doubles its step when zoomed out so dots stay ≥ 12 px apart. */
function gridStyle(v: Viewport, grid: number) {
  let dots = (grid > 0 ? grid : 20) * v.zoom
  while (dots > 0 && dots < 12) dots *= 2 // a bad stored grid size or zoom would loop forever
  return { backgroundSize: `${dots}px ${dots}px`, backgroundPosition: `${v.x}px ${v.y}px` }
}

function zoomBy(el: HTMLElement, v: Viewport, set: (v: Viewport) => void, factor: number) {
  const mx = el.clientWidth / 2, my = el.clientHeight / 2
  const zoom = clampZoom(v.zoom * factor)
  set({ zoom, x: mx - ((mx - v.x) * zoom) / v.zoom, y: my - ((my - v.y) * zoom) / v.zoom })
}

const toggle = (set: Set<string>, id: string) => {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}

/** The cards lying inside a group. */
const contents = (nodes: Y.Map<CanvasNode>, g: CanvasNode) =>
  [...nodes.values()].filter((n) => n.id !== g.id && n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height)

/** Dragging a group moves the cards inside it, as in Obsidian. */
function withGroupContents(nodes: Y.Map<CanvasNode>, sel: Set<string>): CanvasNode[] {
  const out = new Map<string, CanvasNode>()
  for (const s of sel) {
    const g = nodes.get(s)
    if (!g) continue
    out.set(g.id, g)
    if (g.type === 'group') for (const n of contents(nodes, g)) out.set(n.id, n)
  }
  return [...out.values()]
}

/** A note edited right in its file card: the note's own shared document, so colleagues' edits merge as in a tab. */
function NoteCardEditor({ fid, vault, host, onDone }: { fid: string; vault: Vault; host: LinkHost; onDone: () => void }) {
  const doc = vault.doc(fid)
  if (!doc) return null
  return (
    <div
      className="cv-nodrag cv-file-edit"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && onDone()}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <Editor id={fid} doc={doc} awareness={vault.client.awareness} mode="live" host={host} notesKey={String(vault.version)} readOnly={vault.client.readOnly} />
    </div>
  )
}

/** Ctrl+F: cards whose text, file, address or group label match; Enter / arrows go through them. */
function FindPopover({ doc, nodes, vault, onShow, onClose }: { doc: Y.Doc; nodes: CanvasNode[]; vault: Vault; onShow: (n: CanvasNode) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(-1)
  const query = q.trim().toLowerCase()
  const textOf = (n: CanvasNode) => {
    const fid = n.type === 'file' && n.file?.endsWith('.md') ? vault.resolve(n.file) : undefined
    return [n.type === 'text' ? nodeText(doc, n) : '', n.file, n.url, n.label, fid ? vault.text(fid) : ''].filter(Boolean).join('\n').toLowerCase()
  }
  const hits = query ? nodes.filter((n) => textOf(n).includes(query)) : []
  const go = (i: number) => {
    if (!hits.length) return
    const k = (i + hits.length) % hits.length
    setAt(k)
    onShow(hits[k])
  }
  return (
    <div className="cv-popover cv-find">
      <input
        autoFocus
        placeholder={tx("Найти на холсте…")}
        value={q}
        onChange={(e) => (setQ(e.target.value), setAt(-1))}
        onKeyDown={(e) => {
          const back = e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)
          if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') (e.preventDefault(), go(back ? Math.max(at, 0) - 1 : at + 1))
          else if (e.key === 'Escape') onClose()
        }}
      />
      <span className="muted">{!query ? '' : !hits.length ? tx('Нет совпадений') : at < 0 ? String(hits.length) : `${at + 1} / ${hits.length}`}</span>
    </div>
  )
}

/** A group's background picture (JSON Canvas `background` + `backgroundStyle`). */
function groupBackground(n: CanvasNode): React.CSSProperties {
  if (n.type !== 'group' || !n.background) return {}
  const url = /^https?:\/\//.test(n.background) ? n.background : fileUrl(n.background)
  const style = n.backgroundStyle ?? 'cover'
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: style === 'cover' ? 'cover' : style === 'ratio' ? 'contain' : 'auto',
    backgroundRepeat: style === 'repeat' ? 'repeat' : 'no-repeat',
    backgroundPosition: 'center',
  }
}

/** The colour input's value: a card's hex colour, or the preset's colour as hex. */
function hexOf(color?: string): string {
  const c = colorOf(color)
  return c && /^#[0-9a-f]{6}$/i.test(c) ? c : '#0d7480'
}

/** Waits (at most `ms`) until the pictures under `root` have loaded or failed; lazy ones would never load off screen. */
async function imagesLoaded(root: HTMLElement, ms = 10_000) {
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r))) // the new cards' effects have put their <img> in
  const pending = [...root.querySelectorAll('img')].filter((img) => {
    img.loading = 'eager'
    return !img.complete
  })
  const each = pending.map((img) => new Promise((r) => (img.addEventListener('load', r, { once: true }), img.addEventListener('error', r, { once: true }))))
  await Promise.race([Promise.all(each), new Promise((r) => setTimeout(r, ms))])
}

/** Vault pictures (bedrock-file:) as data: URLs while the PNG is drawn; returns the undo. */
/**
 * The edges' look comes from CSS (fill: none, currentColor, dashes), which html-to-image does not carry into SVG children:
 * without this, PNG exports show no lines and filled black loops. Writes the computed values as attributes; returns the undo.
 */
function inlineSvgStyles(root: HTMLElement): () => void {
  const props = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap'] as const
  const undo: (() => void)[] = []
  for (const el of root.querySelectorAll<SVGElement>('.cv-edges path, .cv-edges circle')) {
    const cs = getComputedStyle(el)
    for (const prop of props) {
      const before = el.getAttribute(prop)
      el.setAttribute(prop, cs.getPropertyValue(prop))
      undo.push(() => (before == null ? el.removeAttribute(prop) : el.setAttribute(prop, before)))
    }
  }
  return () => undo.forEach((f) => f())
}

async function inlineLocalImages(root: HTMLElement): Promise<() => void> {
  const undo: (() => void)[] = []
  const toData = async (url: string) => {
    const blob = await (await fetch(url)).blob()
    return await new Promise<string>((ok, fail) => {
      const r = new FileReader()
      r.onload = () => ok(String(r.result))
      r.onerror = () => fail(r.error)
      r.readAsDataURL(blob)
    })
  }
  await Promise.all([
    ...[...root.querySelectorAll<HTMLImageElement>('img[src^="bedrock-file:"]')].map(async (img) => {
      const src = img.src
      try {
        img.src = await toData(src)
        undo.push(() => (img.src = src))
      } catch {
        // stays a placeholder in the picture
      }
    }),
    ...[...root.querySelectorAll<HTMLElement>('[style*="bedrock-file:"]')].map(async (el) => {
      const bg = el.style.backgroundImage
      const url = /url\("?([^")]+)"?\)/.exec(bg)?.[1]
      if (!url) return
      try {
        el.style.backgroundImage = `url("${await toData(url)}")`
        undo.push(() => (el.style.backgroundImage = bg))
      } catch {
        // stays without its background
      }
    }),
  ])
  return () => undo.forEach((f) => f())
}
