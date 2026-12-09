import { forceCollide } from 'd3-force-3d'
import ForceGraph from 'force-graph'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { showContextMenu } from './ContextMenu'
import { buildGraph, type GraphFilter, type GraphLink, type GraphNode, linkTargets, resolveLink } from './links'
import { type NoteTitleSource, onRenderChange, renderSettings } from './renderSettings'
import { parseQuery, type SearchNote } from './search'
import { ChevronRight, Pause, Pin, PinOff, Play, RotateCcw, Settings2, X } from 'lucide'
import { Icon } from './Icon'
import { MOBILE_MAX_WIDTH } from './mobile'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

type Group = { query: string; color: string }
type Settings = GraphFilter & {
  groups: Group[]
  arrows: boolean
  textFade: number
  nodeSize: number
  linkWidth: number
  center: number
  repel: number
  linkForce: number
  linkDistance: number
  depth: number
  attachments: boolean
  incoming: boolean
  outgoing: boolean
  neighborLinks: boolean
  pinOnDrag: boolean
}

export const GRAPH_DEFAULTS: Settings = {
  search: '', tags: false, existingOnly: false, orphans: true, groups: [],
  arrows: false, textFade: 1, nodeSize: 1, linkWidth: 1,
  center: 0.5, repel: 10, linkForce: 1, linkDistance: 250, depth: 1, attachments: false,
  incoming: true, outgoing: true, neighborLinks: true, pinOnDrag: true,
}
const DEFAULTS = GRAPH_DEFAULTS
const GROUP_COLORS = ['#d1495b', '#e07b2c', '#c9a227', '#3d8f5a', '#0d7480', '#1f6fb2', '#5b6b8c', '#c2557f']

type Node = GraphNode & { x?: number; y?: number; vx?: number; vy?: number; fx?: number; fy?: number; attachment?: boolean }
type Lapse = { order: string[]; shown: number; playing: boolean }
export type GraphPins = Record<string, { x: number; y: number }>

function loadPins(key: string): GraphPins {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>
    const out: GraphPins = {}
    for (const [id, v] of Object.entries(raw)) {
      const p = v as { x?: unknown; y?: unknown }
      if (p && typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y)) {
        out[id] = { x: p.x, y: p.y }
      }
    }
    return out
  } catch {
    return {}
  }
}

function load(key: string): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(key) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

/** Obsidian-style graph of notes and links. With `localId`, only the neighbourhood of that note. */
export function Graph({ vault, localId, onOpen, compact }: { vault: Vault; localId?: string; onOpen: (node: GraphNode) => void; compact?: boolean }) {
  const storageKey = localId ? 'bedrock.graph.local' : 'bedrock.graph'
  const pinsKey = `bedrock.graph.pins.${localId ?? 'global'}`
  const [settings, setSettings] = useState(() => load(storageKey))
  const [pins, setPins] = useState<GraphPins>(() => loadPins(pinsKey))
  const pinsRef = useRef(pins)
  pinsRef.current = pins
  useEffect(() => {
    const loaded = loadPins(pinsKey)
    pinsRef.current = loaded
    setPins(loaded)
  }, [pinsKey])
  const [titleMode, setTitleMode] = useState<NoteTitleSource>(() => renderSettings().noteTitleSource)
  useEffect(() => onRenderChange(() => setTitleMode(renderSettings().noteTitleSource)), [])
  const [panelOpen, setPanelOpen] = useState(() => !compact && (typeof window === 'undefined' || window.innerWidth > MOBILE_MAX_WIDTH))
  const host = useRef<HTMLDivElement>(null)
  const graph = useRef<ForceGraph<Node, GraphLink>>(null)
  const shape = useRef('') // the notes and links last handed to the canvas
  const [lapse, setLapse] = useState<Lapse | null>(null)
  const live = useRef({
    settings,
    hover: null as Node | null,
    neighbours: new Set<string>(),
    peers: new Map<string, string>(),
    noteById: new Map<string, SearchNote>(),
    groupMatchers: [] as { color: string; query: string; parsed: ReturnType<typeof parseQuery> }[],
    groupColor: new Map<string, string>(),
    scale: 1,
  })
  live.current.settings = settings
  const peers = new Map(vault.peers().flatMap((p) => (p.doc ? [[p.doc, p.color] as const] : [])))
  live.current.peers = peers
  const peerKey = [...peers].join()
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen

  // vault.version also moves on every keystroke and colleague's cursor: re-reading every note each time froze the graph
  const graphVersion = useThrottled(vault.version, 1000)
  const notes = useMemo(
    () => vault.notesWithText().filter((n) => !vault.isExcluded(n.path)),
    [vault, graphVersion], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const search = useDeferredValue(settings.search) // typing a filter must not wait for each rebuild
  live.current.noteById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes])
  live.current.groupMatchers = useMemo(
    () => settings.groups.map((g) => ({ color: g.color, query: g.query, parsed: parseQuery(g.query) })),
    [settings.groups],
  )

  const full = useMemo(() => {
    const parsedSearch = parseQuery(search)
    const graphData = buildGraph(
      notes,
      {
        ...settings,
        search,
        matchNote: parsedSearch ? (n) => parsedSearch.test(live.current.noteById.get(n.id) ?? { ...n, props: {} }) : undefined,
        titleOf: (n) => vault.noteTitle(n.id, titleMode),
      },
      localId ? { id: localId, depth: settings.depth, incoming: settings.incoming, outgoing: settings.outgoing, neighborLinks: settings.neighborLinks } : undefined,
    )
    return settings.attachments
      ? withAttachments(graphData, notes, vault.allFiles().filter((f) => f.hash && !vault.isExcluded(f.path)), { ...settings, search }, !!localId)
      : graphData
  }, [notes, titleMode, search, settings.tags, settings.existingOnly, settings.orphans, settings.depth, settings.attachments, settings.incoming, settings.outgoing, settings.neighborLinks, localId]) // eslint-disable-line react-hooks/exhaustive-deps

  const data = useMemo(() => (lapse ? lapseFrame(full, new Set(lapse.order.slice(0, lapse.shown))) : full), [full, lapse])
  // Group colours once per change, not per node per frame (each test runs a search query).
  live.current.groupColor = useMemo(() => {
    const out = new Map<string, string>()
    if (live.current.groupMatchers.length) {
      for (const n of data.nodes) {
        const c = matchGroupColor(n, live.current.groupMatchers, live.current.noteById)
        if (c) out.set(n.id, c)
      }
    }
    return out
  }, [data, settings.groups]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!lapse?.playing) return
    const step = Math.max(1, Math.ceil(lapse.order.length / 100))
    const timer = setInterval(() => setLapse((l) => (!l ? l : l.shown + step >= l.order.length ? null : { ...l, shown: l.shown + step })), 100)
    return () => clearInterval(timer)
  }, [lapse?.playing, lapse?.order]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleLapse = async () => {
    if (lapse) return setLapse({ ...lapse, playing: !lapse.playing })
    const stats = await window.bedrock.stats()
    const files = full.nodes.filter((n) => n.kind === 'note' && n.path)
    const ctime = (n: GraphNode) => stats[n.path!]?.ctime ?? 0
    setLapse({ order: files.sort((a, b) => ctime(a) - ctime(b)).map((n) => n.id), shown: 0, playing: true })
  }

  // Drawing-only settings: the canvas stops redrawing once the layout settles, so ask for a frame right away.
  useEffect(() => {
    const g = graph.current
    g?.linkWidth(g.linkWidth())
  }, [peerKey, settings.groups, settings.textFade, settings.linkWidth, live.current.groupColor])

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(settings))
  }, [storageKey, settings])

  const commitPins = (next: GraphPins) => {
    pinsRef.current = next
    setPins(next)
    if (Object.keys(next).length) localStorage.setItem(pinsKey, JSON.stringify(next))
    else localStorage.removeItem(pinsKey)
  }

  const pinNode = (node: Node) => {
    if (typeof node.x !== 'number' || typeof node.y !== 'number') return
    node.fx = node.x
    node.fy = node.y
    commitPins({ ...pinsRef.current, [node.id]: { x: Math.round(node.x * 10) / 10, y: Math.round(node.y * 10) / 10 } })
  }

  const unpinNode = (node: Node) => {
    node.fx = undefined
    node.fy = undefined
    const next = { ...pinsRef.current }
    delete next[node.id]
    commitPins(next)
    graph.current?.d3ReheatSimulation()
  }

  const saveAllPositions = () => {
    const g = graph.current
    if (!g) return
    const next: GraphPins = { ...pinsRef.current }
    for (const node of g.graphData().nodes) {
      if (typeof node.x === 'number' && typeof node.y === 'number') {
        node.fx = node.x
        node.fy = node.y
        next[node.id] = { x: Math.round(node.x * 10) / 10, y: Math.round(node.y * 10) / 10 }
      }
    }
    commitPins(next)
  }

  const clearPins = () => {
    const g = graph.current
    if (g) {
      for (const node of g.graphData().nodes) {
        node.fx = undefined
        node.fy = undefined
      }
      g.d3ReheatSimulation()
    }
    commitPins({})
  }

  // Create the canvas once.
  useEffect(() => {
    const el = host.current!
    const css = getComputedStyle(document.documentElement)
    const color = (name: string) => css.getPropertyValue(name).trim()
    // Theme colours read once per frame, not per node and link (each read is a style lookup).
    const readPalette = () => ({
      accent: color('--accent'), line: color('--graph-line'), text: color('--text'), font: css.getPropertyValue('--font-interface'),
      note: color('--graph-node'), tag: color('--graph-tag'), unresolved: color('--graph-unresolved'), faint: color('--faint'),
    })
    let pal = readPalette()
    const g = new ForceGraph<Node, GraphLink>(el)
      .backgroundColor('rgba(0,0,0,0)')
      .nodeId('id')
      .nodeLabel(() => '')
      .onRenderFramePre((_ctx, scale) => {
        live.current.scale = scale
        pal = readPalette()
      })
      .linkColor((l) => (isHot(l) ? pal.accent : pal.line))
      .linkWidth((l) => live.current.settings.linkWidth * (isHot(l) ? 2 : 1) * linkZoom(live.current.scale))
      .linkDirectionalArrowRelPos(1)
      .nodeCanvasObject((node, ctx, scale) => {
        const s = live.current.settings
        const r = radius(node, s) * nodeZoom(scale)
        const hover = live.current.hover
        const dim = hover && hover !== node && !live.current.neighbours.has(node.id)
        ctx.globalAlpha = dim ? 0.25 : 1
        ctx.beginPath()
        ctx.arc(node.x!, node.y!, r, 0, 2 * Math.PI)
        ctx.fillStyle =
          node.id === localId
            ? pal.accent
            : live.current.groupColor.get(node.id) ?? (node.attachment ? pal.faint : node.kind === 'note' ? pal.note : node.kind === 'tag' ? pal.tag : pal.unresolved)
        ctx.fill()
        const peer = live.current.peers.get(node.id)
        if (peer) {
          ctx.beginPath()
          ctx.arc(node.x!, node.y!, r + 2.5 / scale, 0, 2 * Math.PI)
          ctx.strokeStyle = peer
          ctx.lineWidth = 2 / scale
          ctx.stroke()
        } else if (node.fx !== undefined && node.fy !== undefined) {
          ctx.beginPath()
          ctx.arc(node.x!, node.y!, r + 1.8 / scale, 0, 2 * Math.PI)
          ctx.strokeStyle = pal.accent
          ctx.lineWidth = 1.2 / scale
          ctx.stroke()
        }
        if (scale >= s.textFade || node === hover || live.current.neighbours.has(node.id)) {
          ctx.font = `${12 / scale}px ${pal.font}`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'top'
          ctx.fillStyle = pal.text
          ctx.fillText(node.name, node.x!, node.y! + r + 2 / scale)
        }
        ctx.globalAlpha = 1
      })
      .nodePointerAreaPaint((node, paint, ctx, scale) => {
        ctx.fillStyle = paint
        ctx.beginPath()
        ctx.arc(node.x!, node.y!, radius(node, live.current.settings) * nodeZoom(scale) + (COARSE ? 8 : 2) / scale, 0, 2 * Math.PI)
        ctx.fill()
      })
      .onNodeHover((node) => {
        live.current.hover = node
        live.current.neighbours = new Set(node ? g.graphData().links.flatMap((l) => (end(l.source) === node.id ? [end(l.target)] : end(l.target) === node.id ? [end(l.source)] : [])) : [])
        el.style.cursor = node ? 'pointer' : ''
      })
      .onNodeClick((node) => onOpenRef.current(node))
      .onNodeDragEnd((node) => {
        if (live.current.settings.pinOnDrag) pinNode(node)
      })
      .onNodeRightClick((node, e) => {
        const pinned = node.id in pinsRef.current
        showContextMenu(e, [
          pinned
            ? { label: tx('Открепить узел'), icon: PinOff, run: () => unpinNode(node) }
            : { label: tx('Закрепить узел здесь'), icon: Pin, run: () => pinNode(node) },
          { label: tx('Открыть'), run: () => onOpenRef.current(node) },
        ])
      })
      .cooldownTicks(200)
      // Without it big notes sit on top of each other: every node keeps its full drawn size clear around it.
      .d3Force('collide', forceCollide<Node>((n) => radius(n, live.current.settings) + 4).iterations(2) as never)
    graph.current = g
    shape.current = '' // a new canvas has no data yet

    const fit = () => g.width(el.clientWidth).height(el.clientHeight)
    fit()
    const resize = new ResizeObserver(fit)
    resize.observe(el)
    return () => {
      resize.disconnect()
      g._destructor()
      graph.current = null
    }

    function isHot(l: GraphLink) {
      const hover = live.current.hover
      return !!hover && (end(l.source) === hover.id || end(l.target) === hover.id)
    }
  }, [localId])

  useEffect(() => {
    const g = graph.current
    if (!g) return
    // Same notes and links (only text or presence changed): keep the layout still instead of restarting it.
    const next = data.nodes.map((n) => `${n.id}\u0001${n.name}\u0001${n.degree}\u0001${n.kind}`).join('\u0002') + '\u0003' + data.links.map((l) => `${end(l.source)}>${end(l.target)}`).join('\u0002')
    if (next === shape.current) return
    shape.current = next
    const old = new Map(g.graphData().nodes.map((n) => [n.id, n]))
    const saved = pinsRef.current
    const nodes = data.nodes.map((n) => {
      const p = saved[n.id]
      const prev = old.get(n.id)
      return p ? { ...prev, ...n, x: p.x, y: p.y, fx: p.x, fy: p.y } : { ...prev, ...n }
    })
    g.graphData({ nodes, links: data.links.map((l) => ({ ...l })) })
  }, [data])

  useEffect(() => {
    const g = graph.current
    if (!g) return
    g.linkDirectionalArrowLength(settings.arrows ? 4 : 0)
    g.d3Force('charge')?.strength(-settings.repel * 10)
    // Measured edge to edge: a neighbour pulled to a fixed distance from a big note's centre would sit on top of it.
    const edge = (x: unknown) => (typeof x === 'object' && x ? radius(x as Node, settings) : 0)
    g.d3Force('link')?.distance((l: GraphLink) => settings.linkDistance / 4 + edge(l.source) + edge(l.target)).strength(settings.linkForce)
    g.d3Force('center')?.strength?.(settings.center)
    ;(g.d3Force('collide') as unknown as ReturnType<typeof forceCollide<Node>> | undefined)?.radius((n) => radius(n, settings) + 4) // re-reads the sizes
    g.d3ReheatSimulation()
  }, [settings.arrows, settings.repel, settings.linkDistance, settings.linkForce, settings.center, settings.nodeSize])

  const set = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }))

  return (
    <div className="graph">
      <div className="graph-canvas" ref={host} />
      {panelOpen ? (
        <div className="graph-panel">
          <div className="graph-panel-head">
            <button title={tx("Сбросить настройки")} aria-label={tx("Сбросить настройки")} onClick={() => setSettings(DEFAULTS)}><Icon icon={RotateCcw} size={14} /></button>
            <button title={tx("Закрыть")} aria-label={tx("Закрыть")} onClick={() => setPanelOpen(false)}><Icon icon={X} size={14} /></button>
          </div>
          <Section title={tx("Фильтры")} open>
            <input placeholder={tx("Поиск: path:, tag:, -исключить, [свойство]…")} value={settings.search} onChange={(e) => set({ search: e.target.value })} />
            <Toggle label={tx("Теги")} value={settings.tags} set={(tags) => set({ tags })} />
            <Toggle label={tx("Вложения")} value={settings.attachments} set={(attachments) => set({ attachments })} />
            <Toggle label={tx("Только существующие файлы")} value={settings.existingOnly} set={(existingOnly) => set({ existingOnly })} />
            <Toggle label={tx("Сироты")} value={settings.orphans} set={(orphans) => set({ orphans })} />
            {localId && (
              <>
                <Slider label={tx("Глубина")} value={settings.depth} min={1} max={5} step={1} set={(depth) => set({ depth })} />
                <Toggle label={tx("Входящие связи")} value={settings.incoming} set={(incoming) => set({ incoming })} />
                <Toggle label={tx("Исходящие связи")} value={settings.outgoing} set={(outgoing) => set({ outgoing })} />
                <Toggle label={tx("Связи соседей")} value={settings.neighborLinks} set={(neighborLinks) => set({ neighborLinks })} />
              </>
            )}
          </Section>
          <Section title={tx("Группировка")}>
            {settings.groups.map((group, i) => (
              <div className="graph-group" key={i}>
                <input type="color" value={group.color} onChange={(e) => set({ groups: settings.groups.map((g, j) => (j === i ? { ...g, color: e.target.value } : g)) })} />
                <input placeholder={tx("path:, tag:#тег, [свойство]…")} value={group.query} onChange={(e) => set({ groups: settings.groups.map((g, j) => (j === i ? { ...g, query: e.target.value } : g)) })} />
                <button aria-label={tx("Удалить группу")} onClick={() => set({ groups: settings.groups.filter((_, j) => j !== i) })}><Icon icon={X} size={14} /></button>
              </div>
            ))}
            <button onClick={() => set({ groups: [...settings.groups, { query: '', color: GROUP_COLORS[settings.groups.length % GROUP_COLORS.length] }] })}>
              {tx("Новая группа")}
            </button>
          </Section>
          <Section title={tx("Отображение")}>
            <Toggle label={tx("Стрелки")} value={settings.arrows} set={(arrows) => set({ arrows })} />
            <Slider label={tx("Порог исчезновения текста")} value={settings.textFade} min={0.2} max={4} step={0.1} set={(textFade) => set({ textFade })} />
            <Slider label={tx("Размер узлов")} value={settings.nodeSize} min={0.3} max={3} step={0.1} set={(nodeSize) => set({ nodeSize })} />
            <Slider label={tx("Толщина связей")} value={settings.linkWidth} min={0.2} max={4} step={0.1} set={(linkWidth) => set({ linkWidth })} />
            <Toggle label={tx("Закреплять узлы при перетаскивании")} value={settings.pinOnDrag} set={(pinOnDrag) => set({ pinOnDrag })} />
            <button onClick={saveAllPositions}>
              <Icon icon={Pin} size={14} /> {tx("Сохранить раскладку")}
            </button>
            {Object.keys(pins).length > 0 && (
              <button onClick={clearPins}>
                <Icon icon={PinOff} size={14} /> {tx("Сбросить позиции ({0})", Object.keys(pins).length)}
              </button>
            )}
            <button onClick={() => void toggleLapse()}>
              <Icon icon={lapse?.playing ? Pause : Play} size={14} /> {lapse ? (lapse.playing ? tx('Пауза') : tx('Продолжить')) : tx('Анимация по времени создания')}
            </button>
            {lapse && <button onClick={() => setLapse(null)}>{tx("Показать всё")}</button>}
          </Section>
          <Section title={tx("Силы")}>
            <Slider label={tx("Центр")} value={settings.center} min={0} max={1} step={0.05} set={(center) => set({ center })} />
            <Slider label={tx("Отталкивание")} value={settings.repel} min={0} max={30} step={0.5} set={(repel) => set({ repel })} />
            <Slider label={tx("Связи")} value={settings.linkForce} min={0} max={1} step={0.05} set={(linkForce) => set({ linkForce })} />
            <Slider label={tx("Расстояние")} value={settings.linkDistance} min={30} max={500} step={10} set={(linkDistance) => set({ linkDistance })} />
          </Section>
        </div>
      ) : (
        <button className="graph-panel-open" title={tx("Настройки графа")} aria-label={tx("Настройки графа")} onClick={() => setPanelOpen(true)}><Icon icon={Settings2} /></button>
      )}
    </div>
  )
}

function withAttachments(
  graph: { nodes: GraphNode[]; links: GraphLink[] },
  notes: { id: string; text: string }[],
  attachments: { id: string; path: string }[],
  s: Settings,
  local: boolean,
): { nodes: Node[]; links: GraphLink[] } {
  const nodes = new Map<string, Node>(graph.nodes.map((n) => [n.id, { ...n }]))
  const links = [...graph.links]
  const search = s.search.trim().toLowerCase()
  const add = (f: { id: string; path: string }) => {
    if (!nodes.has(f.id)) nodes.set(f.id, { id: f.id, name: f.path.split('/').pop()!, kind: 'note', path: f.path, degree: 0, attachment: true })
    return nodes.get(f.id)!
  }
  for (const n of notes) {
    const from = nodes.get(n.id)
    if (!from) continue
    for (const id of new Set(linkTargets(n.text).flatMap((t) => resolveLink(t, attachments)?.id ?? []))) {
      add(attachments.find((a) => a.id === id)!).degree++
      from.degree++
      links.push({ source: n.id, target: id })
    }
  }
  if (!local && s.orphans) for (const f of attachments) if (!search || f.path.toLowerCase().includes(search)) add(f)
  return { nodes: [...nodes.values()], links }
}

function lapseFrame(graph: { nodes: GraphNode[]; links: GraphLink[] }, visible: Set<string>) {
  const linked = new Set(graph.links.flatMap((l) => (visible.has(l.source) ? [l.target] : visible.has(l.target) ? [l.source] : [])))
  const nodes = graph.nodes.filter((n) => visible.has(n.id) || (!(n.kind === 'note' && n.path) && linked.has(n.id)))
  const ids = new Set(nodes.map((n) => n.id))
  return { nodes, links: graph.links.filter((l) => ids.has(l.source) && ids.has(l.target)) }
}

const end = (x: unknown) => (typeof x === 'object' && x ? (x as Node).id : String(x))
const radius = (node: Node, s: Settings) => Math.sqrt(1 + node.degree) * 3 * s.nodeSize
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
/** Zoomed in, nodes grow like √zoom instead of zoom: 4× closer is 2× bigger, so they open up instead of filling the screen. */
export const nodeZoom = (scale: number) => (scale > 1 ? 1 / Math.sqrt(scale) : 1)
/** Link width on screen: the set width zoomed in, thinner zoomed out so a dense graph is not a solid web. */
export const linkZoom = (scale: number) => Math.min(1, Math.max(0.3, Math.sqrt(scale)))

/** `value`, updated at most once per `ms` (the latest value wins). */
function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value)
  const last = useRef(0)
  useEffect(() => {
    const t = setTimeout(() => ((last.current = Date.now()), setShown(value)), Math.max(0, last.current + ms - Date.now()))
    return () => clearTimeout(t)
  }, [value, ms])
  return shown
}

function matchGroupColor(
  node: Node,
  groups: { color: string; query: string; parsed: ReturnType<typeof parseQuery> }[],
  noteById: Map<string, SearchNote>,
): string | undefined {
  const note = node.kind === 'note' ? noteById.get(node.id) : undefined
  for (const g of groups) {
    if (!g.query.trim()) continue
    if (note && g.parsed) {
      if (g.parsed.test(note)) return g.color
    } else {
      const q = g.query.trim().toLowerCase()
      if (q.startsWith('tag:')) {
        const wanted = q.slice(4).replace(/^#/, '')
        const t = node.name.toLowerCase().replace(/^#/, '')
        if (node.kind === 'tag' && wanted && (t === wanted || t.startsWith(`${wanted}/`))) return g.color
      } else if (node.path?.toLowerCase().includes(q)) return g.color
    }
  }
}

function Section({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="graph-section" open={open}>
      <summary><Icon icon={ChevronRight} size={14} className="disclosure-chevron" />{title}</summary>
      <div className="graph-section-body">{children}</div>
    </details>
  )
}

function Toggle({ label, value, set }: { label: string; value: boolean; set: (v: boolean) => void }) {
  return (
    <label className="graph-row">
      <span>{label}</span>
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
    </label>
  )
}

function Slider({ label, value, min, max, step, set }: { label: string; value: number; min: number; max: number; step: number; set: (v: number) => void }) {
  return (
    <label className="graph-row column">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => set(Number(e.target.value))} />
    </label>
  )
}
