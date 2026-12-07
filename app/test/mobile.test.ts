import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pinchViewport } from '../src/renderer/src/canvasLayout.ts'
import { buildTree, flattenTree, visibleSlice } from '../src/renderer/src/fileOps.ts'
import { classifyDrawerSwipe, createBackStack, formatQuickCaptureEntry, formatSharedNote, isCommunityPluginSupported, platformInfo, sanitizeInboxPath, toggleBulletLine, toggleHeadingLine, toggleTaskLine } from '../src/renderer/src/mobile.ts'

test('back stack dispatches LIFO, falls through on false, and cleans up on unsubscribe', () => {
  const stack = createBackStack()
  const calls: string[] = []
  assert.equal(stack.dispatch(), false)
  const offA = stack.push(() => (calls.push('a'), true))
  const offB = stack.push(() => (calls.push('b'), false))
  const offC = stack.push(() => (calls.push('c'), true))
  assert.equal(stack.dispatch(), true)
  assert.deepEqual(calls, ['c'])
  offC()
  assert.equal(stack.dispatch(), true)
  assert.deepEqual(calls, ['c', 'b', 'a'])
  offA()
  assert.equal(stack.dispatch(), false)
  offB()
  assert.equal(stack.size(), 0)
})

test('classifyDrawerSwipe distinguishes edge swipes, drawer closes, and scrolls', () => {
  const base = { width: 400, leftOpen: false, rightOpen: false }
  assert.equal(classifyDrawerSwipe({ ...base, startX: 10, dx: 70, dy: 5 }), 'open-left')
  assert.equal(classifyDrawerSwipe({ ...base, startX: 390, dx: -70, dy: -8 }), 'open-right')
  // middle of screen must not trigger edge open
  assert.equal(classifyDrawerSwipe({ ...base, startX: 150, dx: 90, dy: 0 }), null)
  // mostly vertical scroll must be ignored
  assert.equal(classifyDrawerSwipe({ ...base, startX: 10, dx: 60, dy: 80 }), null)
  // closing an open drawer works from anywhere on screen
  assert.equal(classifyDrawerSwipe({ ...base, leftOpen: true, startX: 200, dx: -70, dy: 10 }), 'close-left')
  assert.equal(classifyDrawerSwipe({ ...base, rightOpen: true, startX: 200, dx: 70, dy: 10 }), 'close-right')
})

test('mobile keyboard toolbar line toggles cycle headings, checkboxes, and bullets', () => {
  assert.equal(toggleHeadingLine('Title'), '# Title')
  assert.equal(toggleHeadingLine('# Title'), '## Title')
  assert.equal(toggleHeadingLine('## Title'), '### Title')
  assert.equal(toggleHeadingLine('### Title'), 'Title')

  assert.equal(toggleTaskLine('  Buy milk'), '  - [ ] Buy milk')
  assert.equal(toggleTaskLine('  - [ ] Buy milk'), '  - [x] Buy milk')
  assert.equal(toggleTaskLine('  - [x] Buy milk'), '  Buy milk')
  assert.equal(toggleTaskLine('- Bullet'), '- [ ] Bullet')

  assert.equal(toggleBulletLine('  Item'), '  - Item')
  assert.equal(toggleBulletLine('  - Item'), '  Item')
})

test('flattenTree + visibleSlice virtualize large trees accurately', () => {
  const files = Array.from({ length: 5000 }, (_, i) => ({ id: `f${i}`, path: i < 2500 ? `A/n${i}.md` : `B/n${i}.md` }))
  const tree = buildTree(files)
  const closed = flattenTree(tree, () => false, 'name-asc', {})
  assert.equal(closed.length, 2)
  assert.deepEqual(closed.map((r) => r.key), ['A/', 'B/'])

  const openA = flattenTree(tree, (p) => p === 'A/', 'name-asc', {})
  assert.equal(openA.length, 2502)
  assert.equal(openA[0].depth, 0)
  assert.equal(openA[1].depth, 1)

  const win = visibleSlice(openA.length, 44, 4400, 660, 10)
  assert.equal(win.start, 90)
  assert.equal(win.topPad, 90 * 44)
  assert.ok(win.end - win.start <= 40)
  assert.equal(win.topPad + (win.end - win.start) * 44 + win.bottomPad, openA.length * 44)
})

test('pinchViewport keeps the pinch focal point fixed and clamps zoom', () => {
  const from = { x: 100, y: 50, zoom: 1 }
  // 2x pinch centered at (200, 150) without moving midpoint
  const zoomed = pinchViewport(from, { x: 150, y: 150 }, { x: 250, y: 150 }, { x: 100, y: 150 }, { x: 300, y: 150 })
  assert.equal(zoomed.zoom, 2)
  // world point at screen (200, 150) before pinch was (100, 100); after pinch it must still project to (200, 150)
  assert.equal(100 * zoomed.zoom + zoomed.x, 200)
  assert.equal(100 * zoomed.zoom + zoomed.y, 150)

  // pure pan: same finger spread, shifted by (+30, -20)
  const panned = pinchViewport(from, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 130, y: 80 }, { x: 230, y: 80 })
  assert.equal(panned.zoom, 1)
  assert.equal(panned.x, 130)
  assert.equal(panned.y, 30)

  // clamped zoom
  const clamped = pinchViewport(from, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 1000, y: 0 }, 0.1, 2)
  assert.equal(clamped.zoom, 2)
})

test('platformInfo reports mobile/Android flags on Android and desktop flags on Electron', () => {
  const phone = platformInfo('android', 411)
  assert.equal(phone.isMobile, true)
  assert.equal(phone.isMobileApp, true)
  assert.equal(phone.isAndroidApp, true)
  assert.equal(phone.isPhone, true)
  assert.equal(phone.isTablet, false)
  assert.equal(phone.isDesktop, false)
  assert.equal(phone.isWin, false)

  const tablet = platformInfo('android', 1024)
  assert.equal(tablet.isMobile, true)
  assert.equal(tablet.isPhone, false)
  assert.equal(tablet.isTablet, true)

  const win = platformInfo('win32', 1440)
  assert.equal(win.isDesktop, true)
  assert.equal(win.isMobile, false)
  assert.equal(win.isWin, true)
})

test('isCommunityPluginSupported requires isDesktopOnly: false on Android', () => {
  assert.equal(isCommunityPluginSupported({ isDesktopOnly: false }, true), true)
  assert.equal(isCommunityPluginSupported({ isDesktopOnly: true }, true), false)
  assert.equal(isCommunityPluginSupported({}, true), false)
  assert.equal(isCommunityPluginSupported(null, true), false)

  assert.equal(isCommunityPluginSupported({ isDesktopOnly: true }, false), true)
  assert.equal(isCommunityPluginSupported({}, false), true)
  assert.equal(isCommunityPluginSupported(null, false), false)
})

test('formatSharedNote builds titles and Markdown bodies for URLs, text, and shared files', () => {
  const link = formatSharedNote({ subject: 'Obsidian: Docs [v1]', text: 'https://help.obsidian.md/Home' }, [], 'Fallback')
  assert.equal(link.title, 'Obsidian Docs v1')
  assert.equal(link.body, '[Obsidian: Docs v1](https://help.obsidian.md/Home)')

  const bareUrl = formatSharedNote({ text: 'https://www.example.com/post' }, [], 'Fallback')
  assert.equal(bareUrl.title, 'example.com')
  assert.equal(bareUrl.body, 'https://www.example.com/post')

  const photo = formatSharedNote({ text: 'Whiteboard notes\nLine 2' }, ['![[board.jpg]]'], 'Fallback')
  assert.equal(photo.title, 'Whiteboard notes')
  assert.equal(photo.body, 'Whiteboard notes\nLine 2\n\n![[board.jpg]]')

  const onlyFiles = formatSharedNote({}, ['![[a.png]]', '![[b.png]]'], 'Заметка 2026-12-06')
  assert.equal(onlyFiles.title, 'Заметка 2026-12-06')
  assert.equal(onlyFiles.body, '![[a.png]]\n![[b.png]]')
})

test('Quick Capture helpers sanitize inbox paths and format timestamped bullet entries', () => {
  assert.equal(sanitizeInboxPath(''), 'Inbox.md')
  assert.equal(sanitizeInboxPath('  Notes/Quick  '), 'Notes/Quick.md')
  assert.equal(sanitizeInboxPath('/Daily/Inbox.md'), 'Daily/Inbox.md')
  assert.equal(sanitizeInboxPath('../escape.md'), 'Inbox.md')

  const t = new Date(2026, 11, 7, 9, 5).getTime()
  assert.equal(formatQuickCaptureEntry('Buy coffee', t), '- 09:05 Buy coffee')
  assert.equal(formatQuickCaptureEntry('Line 1\nLine 2', t), '- 09:05 Line 1\n  Line 2')
  assert.equal(formatQuickCaptureEntry('   ', t), '')
})
