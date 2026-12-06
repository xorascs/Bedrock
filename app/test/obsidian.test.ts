// Phase 4: what the window may touch in .obsidian/, the settings bridge, bookmarks, metadata for plugins.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { obsidianAllowed } from '../src/main/obsidianPaths.ts'
import {
  attachmentFromObsidian,
  attachmentToObsidian,
  bedrockCommand,
  bookmarksFromObsidian,
  bookmarksToObsidian,
  changedEntries,
  fromObsidian,
  hotkeyFromObsidian,
  hotkeyToObsidian,
  obsidianCommand,
  toObsidian,
  type BridgeState,
} from '../src/renderer/src/obsidianConfig.ts'
import { computeMetadata, prepareFuzzySearch } from '../src/renderer/src/obsidianMetadata.ts'

test('.obsidian: settings and plugin data read/write, plugin code and themes read only, nothing else', () => {
  assert.equal(obsidianAllowed('app.json', 'write'), true)
  assert.equal(obsidianAllowed('workspace.json', 'read'), false)
  assert.equal(obsidianAllowed('snippets/wide.css', 'delete'), true)
  assert.equal(obsidianAllowed('snippets/x.js', 'read'), false)
  assert.equal(obsidianAllowed('themes/Minimal/theme.css', 'read'), true)
  assert.equal(obsidianAllowed('themes/Minimal/theme.css', 'write'), false)
  assert.equal(obsidianAllowed('plugins/dataview/main.js', 'read'), true)
  assert.equal(obsidianAllowed('plugins/dataview/main.js', 'write'), false)
  assert.equal(obsidianAllowed('plugins/dataview/data.json', 'write'), true)
  for (const bad of ['../app.json', 'plugins/../../x/data.json', 'plugins/.hidden/data.json', 'snippets/a/b.css', 'plugins/a:b/data.json', 'snippets/..']) assert.equal(obsidianAllowed(bad, 'read'), false, bad)
})

const state = (): BridgeState => ({
  vault: { newNoteLocation: 'folder', newNoteFolder: 'Inbox', attachmentLocation: 'subfolder', attachmentSubfolder: 'img', attachmentFolder: '', linkFormat: 'relative', useWikilinks: '', excludedFiles: 'Archive/\n/tmp/', showAllFiles: '', dailyFolder: 'Daily', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'T/day.md', dailyOnStartup: '1', templateFolder: 'T', dateFormat: 'DD.MM', timeFormat: 'HH:mm', uniqueFolder: '', uniqueFormat: 'YYYYMMDD', uniqueTemplate: '' },
  editor: { defaultMode: 'source', defaultView: 'reading', vim: true, lineNumbers: true, tabWidth: 2 },
  render: { strictLineBreaks: true, propertiesMode: 'hidden' },
  appearance: { theme: 'dark', accent: '#ff0000', fontSize: 17, textFont: 'Inter', monoFont: '', interfaceFont: 'Onest', cssTheme: 'Minimal', readableWidth: false },
  core: { graph: false, daily: true },
  graph: { search: 'tag:#x', tags: true, groups: [{ query: 'path:A', color: '#112233' }] },
  hotkeys: { switcher: ['Mod+Shift+O'], 'plugin:dataview:refresh': ['Alt+R'] },
  snippets: ['wide'],
  community: ['dataview'],
  bookmarks: [{ type: 'file', path: 'A.md' }],
})

test('settings survive the round trip through the .obsidian files, keeping keys Bedrock does not know', () => {
  const s = state()
  const app = toObsidian('app.json', s, { promptDelete: false }) as Record<string, unknown>
  assert.equal(app.promptDelete, false)
  assert.equal(app.attachmentFolderPath, './img')
  assert.equal(app.useMarkdownLinks, true)
  assert.deepEqual(app.userIgnoreFilters, ['Archive/', '/tmp/'])
  const back = fromObsidian('app.json', app)
  assert.deepEqual(back.vault, { newNoteLocation: 'folder', newNoteFolder: 'Inbox', linkFormat: 'relative', useWikilinks: '', excludedFiles: 'Archive/\n/tmp/', showAllFiles: '', attachmentLocation: 'subfolder', attachmentSubfolder: 'img' })
  assert.equal(back.editor!.defaultMode, 'source')
  assert.equal(back.editor!.defaultView, 'reading')
  assert.equal(back.render!.propertiesMode, 'hidden')
  const look = fromObsidian('appearance.json', toObsidian('appearance.json', s, {}))
  assert.deepEqual(look.appearance, { theme: 'dark', accent: '#ff0000', fontSize: 17, textFont: 'Inter', monoFont: '', interfaceFont: 'Onest', cssTheme: 'Minimal' })
  assert.deepEqual(look.snippets, ['wide'])
  assert.deepEqual(fromObsidian('daily-notes.json', toObsidian('daily-notes.json', s, {})).vault, { dailyFolder: 'Daily', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'T/day.md', dailyOnStartup: '1' })
  assert.deepEqual(fromObsidian('core-plugins.json', toObsidian('core-plugins.json', s, {})).core!.graph, false)
  assert.deepEqual(fromObsidian('core-plugins.json', ['graph', 'daily-notes']).core!.canvas, false) // the old list form
  assert.deepEqual(fromObsidian('graph.json', toObsidian('graph.json', s, {})).graph!.groups, [{ query: 'path:A', color: '#112233' }])
  const keys = toObsidian('hotkeys.json', s, {}) as Record<string, unknown>
  assert.deepEqual(keys['switcher:open'], [{ modifiers: ['Mod', 'Shift'], key: 'O' }])
  assert.deepEqual(fromObsidian('hotkeys.json', keys).hotkeys, { switcher: ['Mod+Shift+O'], 'plugin:dataview:refresh': ['Alt+R'] })
  assert.deepEqual(fromObsidian('community-plugins.json', ['dataview', 3]), { community: ['dataview'] })
})

test('attachment locations, hotkeys and command ids map both ways', () => {
  assert.deepEqual(attachmentFromObsidian('/'), { attachmentLocation: 'root' })
  assert.deepEqual(attachmentFromObsidian('./'), { attachmentLocation: 'current' })
  assert.deepEqual(attachmentFromObsidian('Files/'), { attachmentLocation: 'folder', attachmentFolder: 'Files' })
  assert.equal(attachmentToObsidian({ attachmentLocation: 'folder', attachmentFolder: 'Files' }), 'Files')
  assert.equal(hotkeyFromObsidian({ modifiers: ['Shift', 'Ctrl'], key: 'k' }), 'Mod+Shift+K')
  assert.deepEqual(hotkeyToObsidian('Mod++'), { modifiers: ['Mod'], key: '+' })
  assert.equal(bedrockCommand('daily-notes'), 'daily')
  assert.equal(bedrockCommand('dataview:refresh'), 'plugin:dataview:refresh')
  assert.equal(obsidianCommand('plugin:dataview:refresh'), 'dataview:refresh')
})

test('only what changed in a file since it was last seen is imported', () => {
  const before = fromObsidian('app.json', { vimMode: false, newLinkFormat: 'shortest' })
  const after = fromObsidian('app.json', { vimMode: true, newLinkFormat: 'shortest' })
  assert.deepEqual(changedEntries(before, after), [['editor', 'vim', true]])
  assert.equal(changedEntries(null, after).length, 2)
})

test('bookmarks: Bedrock ids and flat groups ↔ Obsidian paths and nested groups', () => {
  const paths: Record<string, string> = { n1: 'A.md', n2: 'B/C.md' }
  const items = [
    { kind: 'file' as const, id: 'n1', title: 'Start' },
    { kind: 'group' as const, id: 'g', title: 'Work' },
    { kind: 'heading' as const, id: 'n2', heading: 'Plan', group: 'g' },
    { kind: 'link' as const, url: 'https://x.org', group: 'g' },
    { kind: 'search' as const, query: 'tag:#a' },
  ]
  const obs = bookmarksToObsidian(items, (id) => paths[id])
  assert.deepEqual(obs, [
    { type: 'file', path: 'A.md', title: 'Start' },
    { type: 'group', title: 'Work', items: [{ type: 'file', path: 'B/C.md', subpath: '#Plan' }, { type: 'url', url: 'https://x.org' }] },
    { type: 'search', query: 'tag:#a' },
  ])
  let n = 0
  const back = bookmarksFromObsidian(obs, (p) => Object.keys(paths).find((k) => paths[k] === p), () => `id${++n}`)
  assert.deepEqual(back, [
    { kind: 'file', id: 'n1', title: 'Start' },
    { kind: 'group', id: 'id1', title: 'Work' },
    { kind: 'heading', id: 'n2', heading: 'Plan', group: 'id1' },
    { kind: 'link', url: 'https://x.org', group: 'id1' },
    { kind: 'search', query: 'tag:#a' },
  ])
})

test("plugins' metadata cache: links, embeds, tags, headings, tasks and blocks with positions", () => {
  const c = computeMetadata('---\ntags: [a]\n---\n# Title\nSee [[Note|it]] and ![[pic.png]] #work\n- [ ] task\n  - child ^b1\n```\n[[not a link]]\n```')
  assert.deepEqual(c.frontmatter, { tags: ['a'] })
  assert.equal(c.headings![0].heading, 'Title')
  assert.equal(c.headings![0].position.start.line, 3)
  assert.deepEqual(c.links!.map((l) => [l.link, l.displayText, l.position.start.line, l.position.start.col]), [['Note', 'it', 4, 4]])
  assert.deepEqual(c.embeds!.map((l) => l.link), ['pic.png'])
  assert.deepEqual(c.tags!.map((t) => t.tag), ['#work', '#a'])
  assert.deepEqual(c.listItems!.map((i) => [i.position.start.line, i.parent, i.task]), [[5, -5, ' '], [6, 5, undefined]])
  assert.equal(c.blocks!.b1.position.start.line, 6)
  const match = prepareFuzzySearch('dvw')
  assert.ok(match('Dataview'))
  assert.equal(match('Calendar'), null)
})
