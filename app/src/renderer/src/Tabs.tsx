import { ArrowLeft, ArrowRight, Columns2, FileText, GalleryHorizontal, Globe, LayoutDashboard, Pin, PinOff, Plus, RotateCcw, Rows2, Table, Waypoints, X } from 'lucide'
import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { isLayout, leaves, setSizes } from './layout'
import { useBackHandler } from './mobile'
import { type Closed, closeTab, emptyTab, findExistingTab, loadTabs, navigateState, type NavigateOpts, type PaneTabs, reopen, serialize, splitPane, type State, transferTab, type View, withoutPane } from './tabState'
import { tx } from './i18n.ts'

export type { View } from './tabState'

const TAB_DRAG = 'application/x-bedrock-tab'
const FILE_DRAG = 'application/x-bedrock-note' // a file dragged from the file tree (its id)

function restore(saved: unknown): State | null {
  const s = saved as { layout?: unknown; panes?: Record<string, unknown>; active?: string } | null
  if (!s || !isLayout(s.layout)) return null
  const panes: Record<string, PaneTabs> = {}
  for (const id of leaves(s.layout)) panes[id] = loadTabs(s.panes?.[id]) ?? { tabs: [emptyTab()], active: 0 }
  return { layout: s.layout, panes, active: s.active && s.active in panes ? s.active : leaves(s.layout)[0] }
}

function load(vaultId: string): State {
  try {
    const saved = restore(JSON.parse(localStorage.getItem(`bedrock.panes.${vaultId}`) ?? 'null'))
    if (saved) return saved
    const old = loadTabs(JSON.parse(localStorage.getItem(`bedrock.tabs.${vaultId}`) ?? 'null')) // before split panes
    if (old) return { layout: { pane: 'p1' }, panes: { p1: old }, active: 'p1' }
  } catch {
    // broken saved layout: start fresh
  }
  return { layout: { pane: 'p1' }, panes: { p1: { tabs: [emptyTab()], active: 0 } }, active: 'p1' }
}

/**
 * Obsidian-style workspace: the window split into panes, each with tabs that keep their own history.
 * Opening a note replaces the active tab of the active pane unless asked for a new tab (or the tab is pinned).
 */
export function usePanes(vaultId: string, exists: (view: View) => boolean, persist = true) {
  const [state, setState] = useState(() => (persist ? load(vaultId) : { layout: { pane: 'p1' }, panes: { p1: { tabs: [emptyTab()], active: 0 } }, active: 'p1' }))
  const closed = useRef<Closed[]>([])

  useEffect(() => {
    if (persist) localStorage.setItem(`bedrock.panes.${vaultId}`, JSON.stringify(serialize(state)))
  }, [vaultId, state, persist])

  /** Changes one pane's tabs (`pane` omitted: the active one). */
  const update = useCallback((f: (t: PaneTabs) => PaneTabs, pane?: string) => {
    setState((s) => {
      const id = pane ?? s.active
      return s.panes[id] ? { ...s, panes: { ...s.panes, [id]: f(s.panes[id]) } } : s
    })
  }, [])

  const stateRef = useRef(state)
  stateRef.current = state
  const navigate = useCallback(
    (next: View | null, inNewTab = false, pane?: string, opts?: Pick<NavigateOpts, 'reuseExisting' | 'reuseEmpty'>) =>
      setState((s) => navigateState(s, next, { inNewTab, pane, ...opts })),
    [],
  )
  const findTab = useCallback((target: View, preferredPane?: string) => findExistingTab(stateRef.current, target, preferredPane), [])
  const setActive = useCallback((pane: string) => setState((s) => (s.active === pane || !s.panes[pane] ? s : { ...s, active: pane })), [])
  /** A new pane next to `pane` with the same view, or with `view`; returns its id. */
  const split = useCallback((pane: string, dir: 'row' | 'column', view?: View | null) => {
    const id = `p${crypto.randomUUID().slice(0, 8)}`
    setState((s) => splitPane(s, pane, dir, view, id))
    return id
  }, [])
  const closePane = useCallback((pane: string) => setState((s) => withoutPane(s, pane)), [])
  const resize = useCallback((path: number[], sizes: number[]) => setState((s) => ({ ...s, layout: setSizes(s.layout, path, sizes) })), [])
  const closeAt = useCallback((pane: string, i: number) => {
    setState((s) => {
      const r = closeTab(s, pane, i)
      if (r.closed) closed.current = [...closed.current.slice(-19), r.closed]
      return r.state
    })
  }, [])
  /** Ctrl+Shift+T. */
  const reopenClosed = useCallback(() => {
    const c = closed.current.pop()
    if (c) setState((s) => reopen(s, c))
  }, [])
  const transfer = useCallback((from: string, i: number, to: string, toIndex?: number) => setState((s) => transferTab(s, from, i, to, toIndex)), [])
  /** Workspaces: the whole layout as data, and back. */
  const snapshot = useCallback(() => serialize(state), [state])
  const load2 = useCallback((saved: unknown) => {
    const s = restore(saved)
    if (s) setState(s)
  }, [])

  const tabsOf = (pane: string) => {
    const p = state.panes[pane] ?? { tabs: [], active: 0 }
    const { tabs, active } = p
    const tab = tabs[active]
    const raw = tab?.history[tab.index] ?? null
    const viewOf = (t: (typeof tabs)[number]) => (t.history[t.index] && exists(t.history[t.index]!) ? t.history[t.index] : null)
    const step = (delta: number) =>
      update((q) => ({ ...q, tabs: q.tabs.map((x, i) => (i === q.active ? { ...x, index: Math.max(0, Math.min(x.history.length - 1, x.index + delta)) } : x)) }), pane)
    return {
      pane,
      tabs: tabs.map((t) => ({ key: t.key, view: viewOf(t), pinned: !!t.pinned })),
      active,
      stacked: !!p.stacked,
      view: raw && exists(raw) ? raw : null,
      canBack: !!tab && tab.index > 0,
      canForward: !!tab && tab.index < tab.history.length - 1,
      navigate: (next: View | null, inNewTab = false) => navigate(next, inNewTab, pane),
      back: () => step(-1),
      forward: () => step(1),
      close: (i: number) => closeAt(pane, i),
      select: (i: number) => update((q) => ({ ...q, active: Math.max(0, Math.min(q.tabs.length - 1, i)) }), pane),
      move: (from: number, to: number) => transfer(pane, from, pane, to),
      newTab: () => navigate(null, true, pane),
      togglePin: (i: number) => update((q) => ({ ...q, tabs: q.tabs.map((x, j) => (j === i ? { ...x, pinned: !x.pinned || undefined } : x)) }), pane),
      toggleStacked: () => update((q) => ({ ...q, stacked: !q.stacked || undefined }), pane),
      closeOthers: (i: number) => update((q) => ({ ...q, tabs: q.tabs.filter((x, j) => j === i || x.pinned), active: q.tabs.filter((x, j) => j === i || x.pinned).findIndex((x) => x.key === q.tabs[i].key) }), pane),
    }
  }

  return {
    layout: state.layout,
    active: state.active,
    count: leaves(state.layout).length,
    panes: leaves(state.layout),
    tabsOf,
    navigate,
    findTab,
    setActive,
    split,
    closePane,
    resize,
    reopenClosed,
    transfer,
    snapshot,
    load: load2,
  }
}

export type Panes = ReturnType<typeof usePanes>
export type Tabs = ReturnType<Panes['tabsOf']>

type BarProps = {
  tabs: Tabs
  title: (view: View | null) => string
  onSplit: (dir: 'row' | 'column') => void
  onClosePane?: () => void
  /** A tab dragged in from another pane. */
  onTransfer: (fromPane: string, fromIndex: number, toIndex?: number) => void
  /** A file dragged in from the file tree: open it in a new tab here. */
  onOpenFile: (id: string) => void
}

/** The strip above the note: tabs with close buttons, drag to reorder or to another pane, back/forward, new tab, split. */
export function TabBar({ tabs, title, onSplit, onClosePane, onTransfer, onOpenFile }: BarProps) {
  const [over, setOver] = useState(false)
  const accepts = (e: React.DragEvent) => e.dataTransfer.types.includes(TAB_DRAG) || e.dataTransfer.types.includes(FILE_DRAG)
  const drop = (e: React.DragEvent, toIndex?: number) => {
    setOver(false)
    const tab = e.dataTransfer.getData(TAB_DRAG)
    const file = e.dataTransfer.getData(FILE_DRAG)
    if (!tab && !file) return
    e.preventDefault()
    e.stopPropagation()
    if (file) return onOpenFile(file)
    const { pane, index } = JSON.parse(tab) as { pane: string; index: number }
    onTransfer(pane, index, toIndex)
  }
  const menu = (e: React.MouseEvent, i: number) =>
    showContextMenu(e, [
      { label: tabs.tabs[i].pinned ? tx('Открепить') : tx('Закрепить'), icon: tabs.tabs[i].pinned ? PinOff : Pin, run: () => tabs.togglePin(i) },
      { separator: true },
      { label: tx('Закрыть'), hotkey: 'Ctrl+W', run: () => tabs.close(i) },
      { label: tx('Закрыть остальные'), run: () => tabs.closeOthers(i) },
      { separator: true },
      { label: tx('Разделить вправо'), icon: Columns2, run: () => onSplit('row') },
      { label: tx('Разделить вниз'), icon: Rows2, run: () => onSplit('column') },
      { label: tabs.stacked ? tx('Обычные вкладки') : tx('Вкладки стопкой'), icon: GalleryHorizontal, run: tabs.toggleStacked },
    ])
  return (
    <div
      className={`tabbar${over ? ' drop-target' : ''}`}
      onDragOver={(e) => accepts(e) && (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => drop(e)}
    >
      <button className="icon-btn" title={tx("Назад (Alt+←)")} aria-label={tx("Назад")} disabled={!tabs.canBack} onClick={tabs.back}>
        <Icon icon={ArrowLeft} size={15} />
      </button>
      <button className="icon-btn" title={tx("Вперёд (Alt+→)")} aria-label={tx("Вперёд")} disabled={!tabs.canForward} onClick={tabs.forward}>
        <Icon icon={ArrowRight} size={15} />
      </button>
      <div className="tabs-strip" role="tablist">
        {tabs.tabs.map((t, i) => (
          <div
            key={t.key}
            role="tab"
            aria-selected={i === tabs.active}
            className={`tab${i === tabs.active ? ' active' : ''}${t.pinned ? ' pinned' : ''}`}
            draggable
            title={title(t.view)}
            onClick={() => tabs.select(i)}
            onAuxClick={(e) => e.button === 1 && tabs.close(i)}
            onContextMenu={(e) => menu(e, i)}
            onDragStart={(e) => e.dataTransfer.setData(TAB_DRAG, JSON.stringify({ pane: tabs.pane, index: i }))}
            onDragOver={(e) => accepts(e) && e.preventDefault()}
            onDrop={(e) => drop(e, i)}
          >
            {t.pinned && <Icon icon={Pin} size={12} />}
            <span className="tab-title">{title(t.view)}</span>
            {!t.pinned && (
              <button className="tab-close" title={tx("Закрыть вкладку (Ctrl+W)")} aria-label={tx("Закрыть вкладку")} onClick={(e) => (e.stopPropagation(), tabs.close(i))}>
                <Icon icon={X} size={13} />
              </button>
            )}
          </div>
        ))}
        <button className="icon-btn tab-new" title={tx("Новая вкладка (Ctrl+T)")} aria-label={tx("Новая вкладка")} onClick={tabs.newTab}>
          <Icon icon={Plus} size={15} />
        </button>
      </div>
      <button className={`icon-btn${tabs.stacked ? ' is-on' : ''}`} title={tx("Вкладки стопкой")} aria-label={tx("Вкладки стопкой")} onClick={tabs.toggleStacked}>
        <Icon icon={GalleryHorizontal} size={15} />
      </button>
      <button className="icon-btn" title={tx("Разделить вправо")} aria-label={tx("Разделить вправо")} onClick={() => onSplit('row')}>
        <Icon icon={Columns2} size={15} />
      </button>
      <button className="icon-btn" title={tx("Разделить вниз")} aria-label={tx("Разделить вниз")} onClick={() => onSplit('column')}>
        <Icon icon={Rows2} size={15} />
      </button>
      {onClosePane && (
        <button className="icon-btn" title={tx("Закрыть панель")} aria-label={tx("Закрыть панель")} onClick={onClosePane}>
          <Icon icon={X} size={15} />
        </button>
      )}
    </div>
  )
}

const keyOf = (node: import('./layout').Layout): string => ('pane' in node ? node.pane : `s-${keyOf(node.children[0])}`)

/** Draws the split tree; borders between panes can be dragged to resize. */
export function LayoutView({ node, path = [], render, resize }: { node: import('./layout').Layout; path?: number[]; render: (pane: string) => ReactNode; resize: (path: number[], sizes: number[]) => void }) {
  if ('pane' in node) return <>{render(node.pane)}</>
  const startResize = (e: React.PointerEvent<HTMLDivElement>, i: number) => {
    e.preventDefault()
    const box = e.currentTarget.parentElement!.getBoundingClientRect()
    const row = node.dir === 'row'
    const px = row ? box.width : box.height
    const total = node.sizes.reduce((a, b) => a + b, 0)
    const start = row ? e.clientX : e.clientY
    const [a, b] = [node.sizes[i], node.sizes[i + 1]]
    const min = total * 0.08
    const move = (ev: PointerEvent) => {
      const d = (((row ? ev.clientX : ev.clientY) - start) / px) * total
      const na = Math.max(min, Math.min(a + b - min, a + d))
      resize(path, node.sizes.map((s, j) => (j === i ? na : j === i + 1 ? a + b - na : s)))
    }
    const up = () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      document.body.classList.remove('resizing')
    }
    document.body.classList.add('resizing')
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
  }
  return (
    <div className={`split ${node.dir}`}>
      {node.children.map((c, i) => (
        <Fragment key={keyOf(c)}>
          {i > 0 && <div className="split-divider" role="separator" onPointerDown={(e) => startResize(e, i - 1)} />}
          <div className="split-child" style={{ flexGrow: node.sizes[i] }}>
            <LayoutView node={c} path={[...path, i]} render={render} resize={resize} />
          </div>
        </Fragment>
      ))}
    </div>
  )
}

function viewIcon(v: View | null, path?: string) {
  if (!v) return FileText
  if (v.kind === 'graph' || v.kind === 'local') return Waypoints
  if (v.kind === 'web') return Globe
  if (path?.endsWith('.canvas')) return LayoutDashboard
  if (path?.endsWith('.base')) return Table
  return FileText
}

/** Mobile tab switcher overlay: Frost-and-slate list of open tabs with pin, close, reopen and new tab. */
export function TabSwitcher({
  tabs,
  title,
  detail,
  onReopen,
  onClose,
}: {
  tabs: Tabs
  title: (view: View | null) => string
  detail?: (view: View | null) => string | undefined
  onReopen: () => void
  onClose: () => void
}) {
  useBackHandler(true, () => (onClose(), true))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal tab-switcher" role="dialog" aria-modal="true" aria-label={tx('Вкладки')}>
        <div className="modal-head">
          <h2>{tx('Вкладки')} <span className="muted">({tabs.tabs.length})</span></h2>
          <div className="tab-switcher-head-actions">
            <button type="button" className="icon-btn" title={tx('Открыть закрытую вкладку')} aria-label={tx('Открыть закрытую вкладку')} onClick={() => (onReopen(), onClose())}>
              <Icon icon={RotateCcw} size={17} />
            </button>
            <button type="button" className="icon-btn" title={tx('Новая вкладка')} aria-label={tx('Новая вкладка')} onClick={() => (tabs.newTab(), onClose())}>
              <Icon icon={Plus} size={18} />
            </button>
            <button type="button" className="icon-btn" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={onClose}>
              <Icon icon={X} size={18} />
            </button>
          </div>
        </div>
        <div className="tab-switcher-list" role="tablist">
          {tabs.tabs.map((t, i) => {
            const name = title(t.view)
            const rawSub = detail?.(t.view)
            const sub = rawSub && rawSub !== name && rawSub !== `${name}.md` ? rawSub : undefined
            const active = i === tabs.active
            return (
              <div
                key={t.key}
                role="tab"
                aria-selected={active}
                className={`tab-card${active ? ' active' : ''}${t.pinned ? ' pinned' : ''}`}
                onClick={() => (tabs.select(i), onClose())}
              >
                <span className="tab-card-icon"><Icon icon={t.pinned ? Pin : viewIcon(t.view, rawSub)} size={16} /></span>
                <span className="tab-card-copy">
                  <span className="tab-card-title">{name}</span>
                  {sub && <span className="tab-card-sub muted">{sub}</span>}
                </span>
                <button
                  type="button"
                  className={`icon-btn${t.pinned ? ' is-on' : ''}`}
                  title={t.pinned ? tx('Открепить') : tx('Закрепить')}
                  aria-label={t.pinned ? tx('Открепить') : tx('Закрепить')}
                  onClick={(e) => (e.stopPropagation(), tabs.togglePin(i))}
                >
                  <Icon icon={t.pinned ? PinOff : Pin} size={16} />
                </button>
                {!t.pinned && (
                  <button
                    type="button"
                    className="icon-btn"
                    title={tx('Закрыть вкладку')}
                    aria-label={tx('Закрыть вкладку')}
                    onClick={(e) => (e.stopPropagation(), tabs.close(i))}
                  >
                    <Icon icon={X} size={16} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <div className="tab-switcher-foot">
          <button type="button" className="btn-primary" onClick={() => (tabs.newTab(), onClose())}>
            <Icon icon={Plus} size={16} /> {tx('Новая вкладка')}
          </button>
          {tabs.tabs.filter((t, i) => i !== tabs.active && !t.pinned).length > 0 && (
            <button type="button" onClick={() => tabs.closeOthers(tabs.active)}>
              {tx('Закрыть остальные')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
