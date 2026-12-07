import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closeTab, findExistingTab, loadTabs, navigateIn, navigateState, reopen, serialize, splitPane, type State, transferTab } from '../src/renderer/src/tabState.ts'

const note = (id: string) => ({ kind: 'note' as const, id })
const tab = (id: string | null, pinned?: boolean) => ({ key: Math.random().toString(), history: [id ? note(id) : null], index: 0, pinned })
const titles = (s: State, pane: string) => s.panes[pane].tabs.map((t) => (t.history[t.index] as { id: string } | null)?.id ?? '-')

test('a pinned tab keeps its file: links open next to it', () => {
  const p = navigateIn({ tabs: [tab('a', true)], active: 0 }, note('b'), false)
  assert.deepEqual(p.tabs.map((t) => (t.history[t.index] as { id: string }).id), ['a', 'b'])
  assert.equal(p.active, 1)
  const q = navigateIn({ tabs: [tab('a')], active: 0 }, note('b'), false)
  assert.equal(q.tabs.length, 1) // unpinned: replaced, with history
  assert.equal(q.tabs[0].history.length, 2)

  // closing a pinned tab is ignored, but dragging it to another pane still moves it
  let s: State = { layout: { pane: 'p1' }, panes: { p1: { tabs: [tab('a', true), tab('b')], active: 0 } }, active: 'p1' }
  assert.deepEqual(titles(closeTab(s, 'p1', 0).state, 'p1'), ['a', 'b'])
  s = splitPane(s, 'p1', 'row', null)
  const p2 = s.active
  s = transferTab(s, 'p1', 0, p2)
  assert.deepEqual(titles(s, 'p1'), ['b'])
  assert.deepEqual(titles(s, p2), ['a'])
})

test('closing and reopening a tab, closing a pane with its last tab', () => {
  let s: State = { layout: { pane: 'p1' }, panes: { p1: { tabs: [tab('a'), tab('b')], active: 1 } }, active: 'p1' }
  const r = closeTab(s, 'p1', 1)
  assert.deepEqual(titles(r.state, 'p1'), ['a'])
  s = reopen(r.state, r.closed!)
  assert.deepEqual(titles(s, 'p1'), ['a', 'b'])
  assert.equal(s.panes.p1.active, 1)

  s = splitPane(s, 'p1', 'row')
  const second = s.active
  assert.deepEqual(titles(s, second), ['b'])
  const gone = closeTab(s, second, 0)
  assert.deepEqual(Object.keys(gone.state.panes), ['p1'])
  assert.deepEqual(gone.state.layout, { pane: 'p1' })
  const back = reopen(gone.state, gone.closed!) // its pane is gone: comes back in the active one
  assert.deepEqual(titles(back, 'p1'), ['a', 'b', 'b'])
})

test('dragging a tab to another pane, and within a pane', () => {
  let s: State = { layout: { pane: 'p1' }, panes: { p1: { tabs: [tab('a'), tab('b'), tab('c')], active: 0 } }, active: 'p1' }
  s = transferTab(s, 'p1', 2, 'p1', 0)
  assert.deepEqual(titles(s, 'p1'), ['c', 'a', 'b'])
  assert.equal(s.panes.p1.active, 1) // still on "a"
  s = splitPane(s, 'p1', 'column', null) // an empty new pane
  const p2 = s.active
  s = transferTab(s, 'p1', 0, p2)
  assert.deepEqual(titles(s, 'p1'), ['a', 'b'])
  assert.deepEqual(titles(s, p2), ['c']) // replaced the empty tab
  assert.equal(s.active, p2)
})

test('saved tabs round-trip with pinned and stacked flags', () => {
  const s: State = { layout: { pane: 'p1' }, panes: { p1: { tabs: [tab('a', true), tab(null)], active: 1, stacked: true } }, active: 'p1' }
  const saved = JSON.parse(JSON.stringify(serialize(s)))
  const back = loadTabs(saved.panes.p1)!
  assert.equal(back.stacked, true)
  assert.equal(back.tabs[0].pinned, true)
  assert.equal(back.active, 1)
  assert.equal(loadTabs({ tabs: [] }), null)
})

test('sidebar tabs: saved order kept, new panels added, moves between sides', async () => {
  const { movePanel, normalizeSides } = await import('../src/renderer/src/sideLayout.ts')
  const panels = [
    { id: 'files', defaultSide: 'left' as const },
    { id: 'search', defaultSide: 'left' as const },
    { id: 'outline', defaultSide: 'right' as const },
    { id: 'tags', defaultSide: 'left' as const },
  ]
  const s = normalizeSides({ left: ['search', 'gone', 'files'], right: ['files', 'outline'] }, panels)
  assert.deepEqual(s, { left: ['search', 'files', 'tags'], right: ['outline'] }) // unknown dropped, duplicate ignored, new appended
  assert.deepEqual(normalizeSides(null, panels), { left: ['files', 'search', 'tags'], right: ['outline'] })
  assert.deepEqual(movePanel(s, 'tags', 'right', 'outline'), { left: ['search', 'files'], right: ['tags', 'outline'] })
  assert.deepEqual(movePanel(s, 'search', 'left'), { left: ['files', 'tags', 'search'], right: ['outline'] })
})

test('IDE tab navigation reuses existing tabs across panes and openInNewTab reuses empty tabs', () => {
  // openInNewTab with reuseEmpty fills an empty tab instead of leaving a blank tab behind
  let s: State = { layout: { pane: 'p1' }, panes: { p1: { tabs: [tab(null)], active: 0 } }, active: 'p1' }
  s = navigateState(s, note('a'), { inNewTab: true, reuseEmpty: true })
  assert.deepEqual(titles(s, 'p1'), ['a'])
  // second note opens in a new tab next to 'a'
  s = navigateState(s, note('b'), { inNewTab: true, reuseEmpty: true })
  assert.deepEqual(titles(s, 'p1'), ['a', 'b'])
  assert.equal(s.panes.p1.active, 1)

  // IDE reuseExisting switches back to 'a' instead of duplicating it
  s = navigateState(s, note('a'), { inNewTab: true, reuseExisting: true, reuseEmpty: true })
  assert.deepEqual(titles(s, 'p1'), ['a', 'b'])
  assert.equal(s.panes.p1.active, 0)

  // Explicit Ctrl+click (inNewTab: true, reuseExisting: false) still opens a duplicate of the active tab
  s = navigateState(s, note('a'), { inNewTab: true, reuseExisting: false })
  assert.deepEqual(titles(s, 'p1'), ['a', 'a', 'b'])
  assert.equal(s.panes.p1.active, 1)

  // Across split panes: finds 'c' in pane p2 and switches focus there (updating PDF sub if given)
  s = splitPane(s, 'p1', 'row', note('c'))
  const p2 = s.active
  s = { ...s, active: 'p1' }
  assert.deepEqual(findExistingTab(s, note('c'), 'p1'), { pane: p2, index: 0 })
  s = navigateState(s, { kind: 'note', id: 'c', sub: 'page=2' }, { reuseExisting: true })
  assert.equal(s.active, p2)
  assert.deepEqual(s.panes[p2].tabs[0].history[0], { kind: 'note', id: 'c', sub: 'page=2' })
})
