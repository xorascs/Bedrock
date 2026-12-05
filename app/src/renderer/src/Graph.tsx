import ForceGraph from 'force-graph'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildGraph, type GraphFilter, type GraphLink, type GraphNode, linkTargets, resolveLink } from './links'
import { Pause, Play, RotateCcw, Settings2, X } from 'lucide'
import { Icon } from './Icon'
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
}

const DEFAULTS: Settings = {
  search: '', tags: false, existingOnly: false, orphans: true, groups: [],
  arrows: false, textFade: 1, nodeSize: 1, linkWidth: 1,
  center: 0.5, repel: 10, linkForce: 1, linkDistance: 250, depth: 1, attachments: false,
}
const GROUP_COLORS = ['#d1495b', '#e07b2c', '#c9a227', '#3d8f5a', '#0d7480', '#1f6fb2', '#5b6b8c', '#c2557f']

type Node = GraphNode & { x?: number; y?: number; vx?: number; vy?: number; attachment?: boolean }
/** Time-lapse: file ids in creation order, how many are on screen. */
type Lapse = { order: string[]; shown: number; playing: boolean }

function load(key: string): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(key) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

/** Obsidian-style graph of notes and links. With `localId`, only the neighbourhood of that note. */
export function Graph({ vault, localId, onOpen }: { vault: Vault; localId?: string; onOpen: (node: GraphNode) => void }) {
  const storageKey = localId ? 'bedrock.graph.local' : 'bedrock.graph'
  const [settings, setSettings] = useState(() => load(storageKey))
  const [panelOpen, setPanelOpen] = useState(true)
  const host = useRef<HTMLDivElement>(null)
  const graph = useRef<ForceGraph<Node, GraphLink>>(null)
  const [lapse, setLapse] = useState<Lapse | null>(null)
  const live = useRef({ settings, hover: null as Node | null, neighbours: new Set<string>(), peers: new Map<string, string>() })
  live.current.settings = settings
  // colleagues' open files get a ring in their colour
  const peers = new Map(vault.peers().flatMap((p) => (p.doc ? [[p.doc, p.color] as const] : [])))
  live.current.peers = peers
  const peerKey = [...peers].join()
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen

  const full = useMemo(() => {
    const notes = vault.notesWithText().filter((n) => !vault.isExcluded(n.path))
    const graph = buildGraph(notes, settings, localId ? { id: localId, depth: settings.depth } : undefined)
    return settings.attachments ? withAttachments(graph, notes, vault.allFiles().filter((f) => f.hash && !vault.isExcluded(f.path)), settings, !!localId) : graph
    // vault.version changes on every edit; the graph follows content, filters and the open note
  }, [vault.version, settings.search, settings.tags, settings.existingOnly, settings.orphans, settings.depth, settings.attachments, localId]) // eslint-disable-line react-hooks/exhaustive-deps
  const data = useMemo(() => (lapse ? lapseFrame(full, new Set(lapse.order.slice(0, lapse.shown))) : full), [full, lapse])

  // Time-lapse: about 10 s whatever the vault size; at the end the whole graph stays.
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

  // force-graph pauses redraws when idle: nudge it when colleagues move between files
  useEffect(() => {
    const g = graph.current
    g?.linkWidth(g.linkWidth())
  }, [peerKey])

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(settings))
  }, [storageKey, settings])

  // Create the canvas once.
  useEffect(() => {
    const el = host.current!
    const css = getComputedStyle(document.documentElement)
    const color = (name: string) => css.getPropertyValue(name).trim()
    const g = new ForceGraph<Node, GraphLink>(el)
      .backgroundColor('rgba(0,0,0,0)')
      .nodeId('id')
      .nodeLabel(() => '')
      .linkColor((l) => (isHot(l) ? color('--accent') : color('--graph-line')))
      .linkWidth((l) => live.current.settings.linkWidth * (isHot(l) ? 2 : 1))
      .linkDirectionalArrowRelPos(1)
      .nodeCanvasObject((node, ctx, scale) => {
        const s = live.current.settings
        const r = radius(node, s)
        const hover = live.current.hover
        const dim = hover && hover !== node && !live.current.neighbours.has(node.id)
        ctx.globalAlpha = dim ? 0.25 : 1
        ctx.beginPath()
        ctx.arc(node.x!, node.y!, r, 0, 2 * Math.PI)
        ctx.fillStyle = node.id === localId ? color('--accent') : groupColor(node, s) ?? color(node.attachment ? '--faint' : node.kind === 'note' ? '--graph-node' : node.kind === 'tag' ? '--graph-tag' : '--graph-unresolved')
        ctx.fill()
        const peer = live.current.peers.get(node.id)
        if (peer) {
          ctx.beginPath()
          ctx.arc(node.x!, node.y!, r + 2.5 / scale, 0, 2 * Math.PI)
          ctx.strokeStyle = peer
          ctx.lineWidth = 2 / scale
          ctx.stroke()
        }
        if (scale >= s.textFade || node === hover || live.current.neighbours.has(node.id)) {
          ctx.font = `${12 / scale}px ${css.getPropertyValue('--font-interface')}`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'top'
          ctx.fillStyle = color('--text')
          ctx.fillText(node.name, node.x!, node.y! + r + 2 / scale)
        }
        ctx.globalAlpha = 1
      })
      .nodePointerAreaPaint((node, paint, ctx) => {
        ctx.fillStyle = paint
        ctx.beginPath()
        ctx.arc(node.x!, node.y!, radius(node, live.current.settings) + 2, 0, 2 * Math.PI)
        ctx.fill()
      })
      .onNodeHover((node) => {
        live.current.hover = node
        live.current.neighbours = new Set(node ? g.graphData().links.flatMap((l) => (end(l.source) === node.id ? [end(l.target)] : end(l.target) === node.id ? [end(l.source)] : [])) : [])
        el.style.cursor = node ? 'pointer' : ''
      })
      .onNodeClick((node) => onOpenRef.current(node))
      .cooldownTicks(200)
    graph.current = g

    const size = new ResizeObserver(() => g.width(el.clientWidth).height(el.clientHeight))
    size.observe(el)
    return () => {
      size.disconnect()
      g._destructor()
      graph.current = null
    }

    function isHot(l: GraphLink) {
      const hover = live.current.hover
      return !!hover && (end(l.source) === hover.id || end(l.target) === hover.id)
    }
  }, [localId])

  // New data: keep positions of nodes that were already on screen.
  useEffect(() => {
    const g = graph.current
    if (!g) return
    const old = new Map(g.graphData().nodes.map((n) => [n.id, n]))
    const nodes = data.nodes.map((n) => ({ ...old.get(n.id), ...n }))
    g.graphData({ nodes, links: data.links.map((l) => ({ ...l })) })
  }, [data])

  // Forces and display.
  useEffect(() => {
    const g = graph.current
    if (!g) return
    g.linkDirectionalArrowLength(settings.arrows ? 4 : 0)
    g.d3Force('charge')?.strength(-settings.repel * 10)
    g.d3Force('link')?.distance(settings.linkDistance / 4).strength(settings.linkForce)
    g.d3Force('center')?.strength?.(settings.center)
    g.d3ReheatSimulation()
  }, [settings.arrows, settings.repel, settings.linkDistance, settings.linkForce, settings.center])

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
            <input placeholder={tx("Поиск файлов…")} value={settings.search} onChange={(e) => set({ search: e.target.value })} />
            <Toggle label={tx("Теги")} value={settings.tags} set={(tags) => set({ tags })} />
            <Toggle label={tx("Вложения")} value={settings.attachments} set={(attachments) => set({ attachments })} />
            <Toggle label={tx("Только существующие файлы")} value={settings.existingOnly} set={(existingOnly) => set({ existingOnly })} />
            <Toggle label={tx("Сироты")} value={settings.orphans} set={(orphans) => set({ orphans })} />
            {localId && <Slider label={tx("Глубина")} value={settings.depth} min={1} max={5} step={1} set={(depth) => set({ depth })} />}
          </Section>
          <Section title={tx("Группировка")}>
            {settings.groups.map((group, i) => (
              <div className="graph-group" key={i}>
                <input type="color" value={group.color} onChange={(e) => set({ groups: settings.groups.map((g, j) => (j === i ? { ...g, color: e.target.value } : g)) })} />
                <input placeholder={tx("путь или tag:#тег")} value={group.query} onChange={(e) => set({ groups: settings.groups.map((g, j) => (j === i ? { ...g, query: e.target.value } : g)) })} />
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

/** Adds attachment nodes and links from the notes that link or embed them; unlinked ones only with orphans on. */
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

/** The graph with only the files in `visible` (and tags or missing notes they link to). */
function lapseFrame(graph: { nodes: GraphNode[]; links: GraphLink[] }, visible: Set<string>) {
  const linked = new Set(graph.links.flatMap((l) => (visible.has(l.source) ? [l.target] : visible.has(l.target) ? [l.source] : [])))
  const nodes = graph.nodes.filter((n) => visible.has(n.id) || (!(n.kind === 'note' && n.path) && linked.has(n.id)))
  const ids = new Set(nodes.map((n) => n.id))
  return { nodes, links: graph.links.filter((l) => ids.has(l.source) && ids.has(l.target)) }
}

const end = (x: unknown) => (typeof x === 'object' && x ? (x as Node).id : String(x)) // force-graph swaps ids for node objects

function radius(node: Node, s: Settings) {
  return Math.sqrt(1 + node.degree) * 3 * s.nodeSize
}

function groupColor(node: Node, s: Settings): string | undefined {
  for (const g of s.groups) {
    const q = g.query.trim().toLowerCase()
    if (!q) continue
    if (q.startsWith('tag:')) {
      if (node.kind === 'tag' && node.name.toLowerCase() === q.slice(4).replace(/^#?/, '#')) return g.color
    } else if (node.path?.toLowerCase().includes(q)) return g.color
  }
}

function Section({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="graph-section" open={open}>
      <summary>{title}</summary>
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
