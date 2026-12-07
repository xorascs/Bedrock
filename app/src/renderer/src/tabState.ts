// Tabs of the split workspace as plain data: every change is a pure function (tested in app/test/tabs.test.ts).
import { insertSplit, type Layout, leaves, removePane } from './layout.ts'

export type View = { kind: 'note'; id: string; sub?: string } | { kind: 'graph' } | { kind: 'local'; id: string } | { kind: 'web'; url: string }
/** A tab with its own back/forward history; `null` is an empty "new tab". Pinned tabs keep their file. */
export type Tab = { key: string; history: (View | null)[]; index: number; pinned?: boolean }
/** `stacked`: Obsidian's "stacked tabs" — every tab of the pane shown side by side. */
export type PaneTabs = { tabs: Tab[]; active: number; stacked?: boolean }
export type State = { layout: Layout; panes: Record<string, PaneTabs>; active: string }
/** A closed tab, for "reopen closed tab". */
export type Closed = { pane: string; index: number; tab: Tab }

export const MAX_HISTORY = 50
export const newKey = () => crypto.randomUUID()
export const emptyTab = (): Tab => ({ key: newKey(), history: [null], index: 0 })
const same = (a: View | null, b: View | null) => JSON.stringify(a) === JSON.stringify(b)

/** Matches two views pointing at the same target (note id ignoring PDF #sub, graph, local graph id, or web url). */
export function sameTarget(a: View | null, b: View | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'graph') return true
  if (a.kind === 'web' && b.kind === 'web') return a.url === b.url
  if ((a.kind === 'note' && b.kind === 'note') || (a.kind === 'local' && b.kind === 'local')) return a.id === b.id
  return false
}

/** Finds an already open tab showing `target`, checking `preferredPane` (or active pane) first, then other split panes. */
export function findExistingTab(s: State, target: View, preferredPane?: string): { pane: string; index: number } | null {
  const first = preferredPane && s.panes[preferredPane] ? preferredPane : s.active
  const order = [first, ...leaves(s.layout).filter((id) => id !== first)]
  for (const pane of order) {
    const p = s.panes[pane]
    if (!p) continue
    const idx = p.tabs.findIndex((t) => sameTarget(t.history[t.index] ?? null, target))
    if (idx >= 0) return { pane, index: idx }
  }
  return null
}

/** Shows `next` in the active tab, or in a new tab (asked for, or because the active tab is pinned). */
export function navigateIn(p: PaneTabs, next: View | null, inNewTab: boolean, reuseEmpty = false): PaneTabs {
  const { tabs, active } = p
  const t = tabs[active]
  if (!inNewTab && t && same(t.history[t.index], next)) return p
  const openFresh = inNewTab && !(reuseEmpty && next !== null && t && !t.pinned && t.history[t.index] === null)
  if (openFresh || !t || (t.pinned && next !== null)) {
    const at = tabs.length ? active + 1 : 0
    return { ...p, tabs: [...tabs.slice(0, at), { key: newKey(), history: [next], index: 0 }, ...tabs.slice(at)], active: at }
  }
  const history = [...t.history.slice(0, t.index + 1), next].slice(-MAX_HISTORY)
  return { ...p, tabs: tabs.map((x, i) => (i === active ? { ...x, history, index: history.length - 1 } : x)) }
}

export type NavigateOpts = { inNewTab?: boolean; pane?: string; reuseExisting?: boolean; reuseEmpty?: boolean }

/** Navigates across panes: with `reuseExisting` (IDE mode), activates an existing tab showing `next` instead of duplicating it. */
export function navigateState(s: State, next: View | null, opts: NavigateOpts = {}): State {
  const pane = opts.pane && s.panes[opts.pane] ? opts.pane : s.active
  if (next && opts.reuseExisting) {
    const hit = findExistingTab(s, next, pane)
    if (hit) {
      const p = s.panes[hit.pane]
      const tab = p.tabs[hit.index]
      const cur = tab.history[tab.index]
      const needsSub = next.kind === 'note' && next.sub !== undefined && (!cur || cur.kind !== 'note' || cur.sub !== next.sub)
      const nextTabs = needsSub
        ? p.tabs.map((x, i) => (i === hit.index ? { ...x, history: x.history.map((h, j) => (j === x.index ? next : h)) } : x))
        : p.tabs
      return { ...s, active: hit.pane, panes: { ...s.panes, [hit.pane]: { ...p, tabs: nextTabs, active: hit.index } } }
    }
  }
  const p = s.panes[pane]
  if (!p) return s
  return { ...s, active: pane, panes: { ...s.panes, [pane]: navigateIn(p, next, !!opts.inNewTab, !!opts.reuseEmpty) } }
}

/** Removes tab `i` of `pane` (pinned tabs stay unless `force`); the pane closes with its last tab when other panes remain. */
export function closeTab(s: State, pane: string, i: number, force = false): { state: State; closed: Closed | null } {
  const p = s.panes[pane]
  const tab = p?.tabs[i]
  if (!p || !tab || (!force && tab.pinned)) return { state: s, closed: null }
  const closed = tab.history[tab.index] ? { pane, index: i, tab } : null // an empty tab is not worth reopening
  if (p.tabs.length === 1 && leaves(s.layout).length > 1) return { state: withoutPane(s, pane), closed }
  const rest = p.tabs.filter((_, j) => j !== i)
  const next: PaneTabs = rest.length
    ? { ...p, tabs: rest, active: i < p.active || p.active >= rest.length ? Math.max(0, p.active - 1) : p.active }
    : { ...p, tabs: [emptyTab()], active: 0 }
  return { state: { ...s, panes: { ...s.panes, [pane]: next } }, closed }
}

export function withoutPane(s: State, pane: string): State {
  const layout = removePane(s.layout, pane)
  if (!layout) return s // the last pane stays
  const { [pane]: _gone, ...panes } = s.panes
  return { layout, panes, active: s.active === pane ? leaves(layout)[0] : s.active }
}

/** Puts a closed tab back where it was (or in the active pane if its pane is gone), with its history. */
export function reopen(s: State, c: Closed): State {
  const pane = s.panes[c.pane] ? c.pane : s.active
  const p = s.panes[pane]
  const onlyEmpty = p.tabs.length === 1 && !p.tabs[0].history[p.tabs[0].index]
  const tabs = onlyEmpty ? [] : p.tabs
  const at = pane === c.pane ? Math.min(c.index, tabs.length) : tabs.length
  const tab = { ...c.tab, key: newKey() }
  return { ...s, active: pane, panes: { ...s.panes, [pane]: { ...p, tabs: [...tabs.slice(0, at), tab, ...tabs.slice(at)], active: at } } }
}

/** Drags tab `i` of `from` into pane `to` at `toIndex` (end when omitted). */
export function transferTab(s: State, from: string, i: number, to: string, toIndex?: number): State {
  if (from === to) {
    const p = s.panes[from]
    if (!p?.tabs[i]) return s
    const at = Math.max(0, Math.min(toIndex ?? p.tabs.length - 1, p.tabs.length - 1))
    const next = [...p.tabs]
    const [t] = next.splice(i, 1)
    next.splice(at, 0, t)
    return { ...s, panes: { ...s.panes, [from]: { ...p, tabs: next, active: next.findIndex((x) => x.key === p.tabs[p.active].key) } } }
  }
  const src = s.panes[from]
  const dst = s.panes[to]
  const tab = src?.tabs[i]
  if (!tab || !dst) return s
  const { state: afterClose } = closeTab(s, from, i, true)
  const target = afterClose.panes[to]
  const onlyEmpty = target.tabs.length === 1 && !target.tabs[0].history[target.tabs[0].index]
  const tabs = onlyEmpty ? [] : target.tabs
  const at = Math.max(0, Math.min(toIndex ?? tabs.length, tabs.length))
  return { ...afterClose, active: to, panes: { ...afterClose.panes, [to]: { ...target, tabs: [...tabs.slice(0, at), tab, ...tabs.slice(at)], active: at } } }
}

/** A new pane next to `pane` (to the right or below) showing `view` (the pane's current view when omitted). */
export function splitPane(s: State, pane: string, dir: 'row' | 'column', view?: View | null, id = `p${newKey().slice(0, 8)}`): State {
  const src = s.panes[pane]
  if (!src) return s
  const t = src.tabs[src.active]
  const shown = view === undefined ? t.history[t.index] : view
  return { layout: insertSplit(s.layout, pane, id, dir), panes: { ...s.panes, [id]: { tabs: [{ key: newKey(), history: [shown], index: 0 }], active: 0 } }, active: id }
}

/** Saved form (localStorage, workspaces): histories trimmed, no React keys. */
export function serialize(s: State) {
  const panes = Object.fromEntries(
    Object.entries(s.panes).map(([id, t]) => [
      id,
      { active: t.active, stacked: t.stacked || undefined, tabs: t.tabs.map((x) => ({ history: x.history.slice(-MAX_HISTORY), index: Math.min(x.index, MAX_HISTORY - 1), pinned: x.pinned || undefined })) },
    ]),
  )
  return { layout: s.layout, panes, active: s.active }
}

export function loadTabs(saved: unknown): PaneTabs | null {
  const s = saved as { tabs?: { history: (View | null)[]; index: number; pinned?: boolean }[]; active?: number; stacked?: boolean } | null
  if (!Array.isArray(s?.tabs) || !s.tabs.length) return null
  const tabs = s.tabs.map((t) => {
    const history = Array.isArray(t.history) && t.history.length ? t.history : [null]
    return { key: newKey(), history, index: Math.max(0, Math.min(Number(t.index) || 0, history.length - 1)), pinned: t.pinned === true || undefined }
  })
  return { tabs, active: Math.max(0, Math.min(Number(s.active) || 0, tabs.length - 1)), stacked: s.stacked === true || undefined }
}
