// Pure parts of the public site, REST API and note readers (no Workers runtime needed).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDate, linkResolver, noteTags, parseYaml, search, stableJson, zonedNow } from '../src/notes.ts'
import { isPublished, serveSite, Site } from '../src/site.ts'

test('frontmatter, links and tags read like Obsidian', () => {
  assert.deepEqual(parseYaml('publish: true\ntags:\n  - a\n  - b\naliases: [x, "y"]\nn: 3\nempty:\n'), { publish: true, tags: ['a', 'b'], aliases: ['x', 'y'], n: 3, empty: null })
  assert.deepEqual(
    parseYaml('meta:\n  author: Alice\n  flags: [1, 2]\nsummary: |\n  line 1\n  line 2\nfolded: >\n  hello\n  world\nbase: &ref shared\ncopy: *ref\n'),
    { meta: { author: 'Alice', flags: [1, 2] }, summary: 'line 1\nline 2\n', folded: 'hello world\n', base: 'shared', copy: 'shared' },
  )
  assert.deepEqual(parseYaml('broken: [1, 2'), {})
  assert.deepEqual(parseYaml('- not\n- a map\n'), {})
  const resolve = linkResolver(['A/Note.md', 'Note.md', 'img/pic.png'])
  assert.equal(resolve('Note'), 'Note.md')
  assert.equal(resolve('a/note'), 'A/Note.md')
  assert.equal(resolve('pic.png'), 'img/pic.png')
  assert.deepEqual(noteTags('---\ntags: [x]\n---\nhello #work and #2024 `#code` #a/b'), ['x', 'work', 'a/b'])
  assert.deepEqual(search([{ path: 'a.md', text: 'Hello world\nbye' }], 'WORLD hello'), [{ path: 'a.md', lines: ['Hello world'] }])
  assert.equal(formatDate(new Date(Date.UTC(2026, 0, 5)), 'YYYY-MM-DD [неделя] D'), '2026-01-05 неделя 5')
  assert.equal(zonedNow('Europe/Moscow', new Date(Date.UTC(2026, 0, 5, 22))).getUTCDate(), 6)
  assert.equal(stableJson({ b: 1, a: { d: 1, c: 2 } }), '{\n  "a": {\n    "c": 2,\n    "d": 1\n  },\n  "b": 1\n}')
})

test('the site shows only published notes, and links to unpublished ones become text', () => {
  const settings = { enabled: true, title: 'Сайт', includeFolders: ['Blog'], excludeFolders: ['Blog/Drafts'] }
  assert.equal(isPublished('Blog/a.md', {}, settings), true)
  assert.equal(isPublished('Blog/Drafts/a.md', {}, settings), false)
  assert.equal(isPublished('Blog/a.md', { publish: false }, settings), false)
  assert.equal(isPublished('x.md', { publish: true }, settings), true)
  const site = new Site({
    base: '/site/v',
    settings,
    attachments: new Map([['pic.png', 'f'.repeat(64)], ['secret.png', 'e'.repeat(64)]]),
    notes: [
      { path: 'Blog/Post.md', text: '---\ndescription: Про пост\n---\n# Раздел\nСм. [[Secret]], [[Other|другую]] и ==важное==.\n![[pic.png|200]]\n> [!tip] Совет\n> текст\n%%скрыто%%' },
      { path: 'Other.md', text: '---\npublish: true\npermalink: other-page\n---\nСсылка на [[Post]]' },
      { path: 'Secret.md', text: 'тайна ![[secret.png]]' },
    ],
  })
  const post = site.page('Blog/Post')!
  assert.match(post, /<title>Post — Сайт<\/title>/)
  assert.match(post, /content="Про пост"/)
  assert.match(post, /<h1 id="раздел">/)
  assert.match(post, /См\. Secret, <a class="internal" href="\/site\/v\/other-page">другую<\/a>/)
  assert.match(post, /<mark>важное<\/mark>/)
  assert.match(post, /<img src="\/site\/v\/file\/f{64}" alt="pic.png" width="200"/)
  assert.match(post, /class="callout callout-tip"[^]*callout-title">Совет/)
  assert.doesNotMatch(post, /скрыто/)
  assert.doesNotMatch(post, /Secret\.md|тайна/)
  assert.match(site.page('other-page')!, /<a class="internal" href="\/site\/v\/Blog\/Post">Post<\/a>/)
  assert.match(site.page('Blog/Post')!, /Ссылки на эту страницу/)
  assert.equal(site.page('Secret'), null)
  assert.deepEqual([...site.files.keys()], ['f'.repeat(64)])
  assert.doesNotMatch(site.searchJson(), /тайна/)
  assert.match(site.sitemap('https://x'), /https:\/\/x\/site\/v\/other-page/)
  assert.match(site.rss('https://x'), /<item><title>/)
})

test('password guessing on the site is limited per address', async () => {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('right')))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const site = new Site({ base: '/site/v', settings: { enabled: true, password: hash }, notes: [], attachments: new Map() })
  const login = (password: string, ip = '1.2.3.4') =>
    serveSite(new Request('https://x/site/v/login', { method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: new URLSearchParams({ password, next: '/site/v/' }) }), '/login', site, () => null, async () => 'secret')
  for (let i = 0; i < 10; i++) assert.equal((await login('wrong')).status, 401)
  assert.equal((await login('right')).status, 429) // even the right password waits now
  assert.equal((await login('right', '5.6.7.8')).status, 303) // other visitors are not blocked
})

test('the site computes ```calc blocks and table formula cells like the app', () => {
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['/'] },
    attachments: new Map(),
    notes: [{ path: 'Balance.md', text: '```calc\nlevel: 1..3\nxp = level ^ 2 * 100\nsum: xp\nchart: xp\n```\n\n| Lvl | Cost | Next |\n| --- | --- | --- |\n| 1 | 100 | =B2 * 1.15 |\n| <b>x</b> | =sum(B2:B2) | =nope( |\n' }],
  })
  const p = site.page('Balance')!
  assert.match(p, /<div class="calc-block"><div class="calc-output"><table><thead><tr><th>level<\/th><th>xp<\/th><\/tr><\/thead>/)
  assert.match(p, /<td class="calc-num">900<\/td>/)
  assert.match(p, /<tfoot><tr><td>Σ<\/td><td class="calc-num">1400<\/td><\/tr><\/tfoot>/)
  assert.match(p, /<svg viewBox="0 0 600 220" class="calc-chart"/)
  assert.match(p, /<td class="cell-formula" title="=B2 \* 1.15">115<\/td>/)
  assert.match(p, /<td class="cell-formula" title="=sum\(B2:B2\)">100<\/td>/)
  assert.match(p, /<td class="cell-formula" title="=nope\(">#ERR<\/td>/)
  assert.doesNotMatch(p, /<b>x<\/b>/) // html: false still holds next to formula cells
})

test('calc use: on the site reads published notes only; bar charts and sliders render', () => {
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['Public'] },
    attachments: new Map(),
    notes: [
      { path: 'Public/Eco.md', text: '```calc\nname: Eco\nk: 2 (1..3)\nlvl: 1..2\nc = lvl * k\nchart: bar c\n```' },
      { path: 'Private/Secret.md', text: '```calc\nname: S\nsecret: 4242\n```' },
      { path: 'Public/Use.md', text: '```calc\nuse: e = [[Eco#Eco]]\nuse: s = [[Secret#S]]\nv = e.k + e.sum_c\n```' },
    ],
  })
  const eco = site.page('Public/Eco')!
  assert.match(eco, /class="calc-bar calc-bar-0"/)
  assert.match(eco, /<td class="calc-num">4<\/td>/) // the slider's written value, k = 2
  assert.doesNotMatch(eco, /calc-sliders/) // the site shows the numbers, no sliders
  const use = site.page('Public/Use')!
  assert.match(use, /<td class="calc-num">8<\/td>/) // 2 + (2 + 4)
  assert.match(use, /use s: [^<]*Secret/) // the private note is "not found"
  assert.doesNotMatch(use, /4242/)
})

test('site bases evaluate formula columns over published pages and draw bar()', () => {
  const base = `formulas:
  progress: bar(note.done, note.total, note.done + "/" + note.total)
  double: note.done * 2
  secretLinks: file("Private/Secret.md")
views:
  - type: table
    name: T
    order: [file.name, formula.progress, formula.double, formula.secretLinks]
`
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['Public'] },
    attachments: new Map(),
    notes: [
      { path: 'Public/Task.md', text: '---\ndone: 3\ntotal: 4\n---\nA' },
      { path: 'Private/Secret.md', text: '---\ndone: 1\ntotal: 1\n---\nS' },
      { path: 'Public/Board.md', text: '```base\n' + base + '```' },
    ],
  })
  const p = site.page('Public/Board')!
  assert.match(p, /<span class="sb-progress" title="3\/4 \(75%\)"><span class="sb-progress-track"><span class="sb-progress-fill" style="width:75%"><\/span>/)
  assert.match(p, /<td>6<\/td><td><\/td><\/tr>/) // file() of an unpublished note is empty (the YAML itself may mention it)
})

test('site canvases draw edges like the app: shared curves, dashed style, spread pairs, self-loops', () => {
  const canvas = JSON.stringify({
    nodes: [{ id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 200, height: 100 }, { id: 'b', type: 'text', text: 'B', x: 400, y: 0, width: 200, height: 100 }],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', style: 'dashed' }, { id: 'e2', fromNode: 'b', toNode: 'a' }, { id: 'l', fromNode: 'a', toNode: 'a', fromSide: 'top', label: 'tick' }],
  })
  const site = new Site({ base: '/site/v', settings: { enabled: true, includeFolders: ['/'] }, attachments: new Map(), notes: [], canvases: [{ path: 'Fsm.canvas', text: canvas }] })
  const p = site.page('Fsm.canvas')!
  assert.match(p, /<g transform="translate\(90,90\)">/) // a self-loop widens the board's margin (world origin moved by +90)
  assert.match(p, /<path d="M200 36C[^"]*400 36" fill="none" stroke="[^"]+" stroke-width="2" stroke-dasharray="8 6"\/>/) // A→B in the upper slot, dashed
  assert.match(p, /<path d="M400 64C[^"]*200 64" fill="none"/) // B→A in the lower one
  assert.match(p, /<path d="M60 0C60 -60 140 -60 140 0" fill="none"/) // the loop above A
  assert.match(p, />tick<\/text>/)
})

test('the site renders keymap caps with clashes and a static dialogue tree, escaped', () => {
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['/'] },
    attachments: new Map(),
    notes: [{ path: 'Game.md', text: '```keymap\n[Walk]\nV | Voice\nCtrl+V | Paste\n[General]\nEsc | Pause\n```\n\n```dialogue\n# start\nNPC: <img src=x onerror=alert(1)>\n> Go -> next\n# next\n> Bye -> END\n```' }],
  })
  const p = site.page('Game')!
  assert.match(p, /<div class="keymap-box"><div class="km-output">/)
  assert.match(p, /<tr class="km-overlap"><td class="km-keys"><kbd>Ctrl<\/kbd><span class="km-plus">\+<\/span><kbd>V<\/kbd>/)
  assert.match(p, /<div class="dialogue-box"><div class="dlg-static">/)
  assert.match(p, /<a href="#dlg\d+-next">next<\/a>/)
  assert.doesNotMatch(p, /<img src=x/)
  assert.match(p, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

test('the site renders math, diagrams, tasks, footnotes, block embeds, foldable callouts, classes and a graph', async () => {
  const { section } = await import('../src/site.ts')
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['/'], lang: 'en' },
    attachments: new Map(),
    notes: [
      { path: 'A.md', text: '---\ncssclasses: [wide, "bad class!"]\n---\nEnergy $E=mc^2$ and\n\n$$\\int x$$\n\n- [ ] todo\n- [x] done\n\nText[^1]\n\n[^1]: The note.\n\n```mermaid\ngraph TD; a-->b\n```\n\n> [!faq]- Folded\n> inside\n\n![[B#^quote]]' },
      { path: 'B.md', text: 'Intro\n\nThe quoted line. ^quote\n\nSee [[A]]' },
    ],
  })
  const a = site.page('A')!
  assert.match(a, /<html lang="en"/)
  assert.match(a, /<article class="wide badclass">/)
  assert.match(a, /<span class="math">E=mc\^2<\/span>/)
  assert.match(a, /<span class="math math-display">\\int x<\/span>/)
  assert.match(a, /<li class="task"><input type="checkbox" disabled> todo/)
  assert.match(a, /<li class="task" data-task="x"><input type="checkbox" disabled checked> done/)
  assert.match(a, /class="footnote-ref"/)
  assert.match(a, /<pre class="mermaid">graph TD; a--&#62;b/)
  assert.match(a, /<details class="callout callout-faq">\s*<summary class="callout-title">Folded<\/summary>[^]*<\/details>/)
  assert.match(a, /<div class="embed"><p>The quoted line.<\/p>/)
  assert.doesNotMatch(a, /Intro/)
  assert.match(a, /<svg class="graph"/)
  assert.match(a, /On this page|Connections/)
  assert.equal(section('a\n\nline one\nline two\n^b1\n\nc', '^b1'), 'line one\nline two')
  assert.equal(section('- x\n- item ^li\n- z', '^li'), 'item')
  const b = site.page('B')!
  assert.doesNotMatch(b, /\^quote/) // block ids are for embeds, not for readers
  assert.match(b, /<h1 class="page-title">B<\/h1>/)
  const titled = new Site({ base: '/s', settings: { enabled: true, includeFolders: ['/'] }, attachments: new Map(), notes: [{ path: 'Note.md', text: '# Note\nbody' }] })
  assert.equal(titled.page('Note')!.match(/<h1/g)!.length, 1) // its own "# Note" is the title
})

test('the published site uses Frost and slate tokens, styled login, and webm player metadata', async () => {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pass')))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, title: 'Docs', includeFolders: ['/'], password: hash, theme: 'dark' },
    attachments: new Map([['Voice.webm', 'a'.repeat(64)], ['Clip.opus', 'b'.repeat(64)]]),
    notes: [{ path: 'Home.md', text: '# Home\n\n![[Voice.webm]]\n\n![[Clip.opus]]' }],
  })
  const page = site.page('Home')!
  assert.doesNotMatch(page, /#7c3aed|#a78bfa/i)
  assert.match(page, /--accent:light-dark\(#0d7480,#4cc2cd\)/)
  assert.match(page, /<video controls playsinline preload="metadata" src="\/site\/v\/file\/a{64}" data-title="Voice\.webm" data-webm="1"><\/video>/)
  assert.match(page, /<audio controls preload="metadata" src="\/site\/v\/file\/b{64}" data-title="Clip\.opus"><\/audio>/)
  const loginRes = await serveSite(new Request('https://x/site/v/'), '/', site, () => null, async () => 'secret')
  const loginHtml = await loginRes.text()
  assert.equal(loginRes.status, 401)
  assert.match(loginHtml, /class="login-shell"/)
  assert.match(loginHtml, /\.login button\{/)
})

test('the site renders read-only .base and .canvas (standalone and embedded) without leaking unpublished notes, and sends strict CSP', async () => {
  const baseYaml = `publish: true
filters:
  and:
    - file.inFolder("Pub")
views:
  - type: table
    name: All
    order: [file.name, status, due]
  - type: kanban
    name: Board
    groupBy: { property: status }
    swimlaneBy: team
  - type: calendar
    name: Cal
    dateProperty: due
`
  const canvasJson = JSON.stringify({
    properties: { publish: true },
    nodes: [
      { id: 'g1', type: 'group', x: 0, y: 0, width: 600, height: 300, label: 'Architecture' },
      { id: 'n1', type: 'text', x: 20, y: 40, width: 200, height: 100, text: '**Frontend** card' },
      { id: 'n2', type: 'file', x: 300, y: 40, width: 220, height: 140, file: 'Pub/TaskA.md' },
      { id: 'n3', type: 'file', x: 300, y: 200, width: 220, height: 80, file: 'Private.md' },
      { id: 'n4', type: 'file', x: 20, y: 180, width: 140, height: 100, file: 'diagram.png' },
    ],
    edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', fromSide: 'right', toSide: 'left', label: 'syncs' }],
  })
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['Pub'], lang: 'ru' },
    attachments: new Map([['diagram.png', 'c'.repeat(64)]]),
    notes: [
      { path: 'Pub/TaskA.md', text: '---\nstatus: Done\nteam: Core\ndue: 2026-12-07\n---\nPublic task body\n\n![[Tasks.base#All]]\n\n![[Arch.canvas]]\n\n```base\nviews:\n  - type: list\n    name: Inline\n```\n' },
      { path: 'Private.md', text: '---\nstatus: Done\nteam: Core\ndue: 2026-12-07\n---\nTOP SECRET BODY' },
    ],
    bases: [{ path: 'Tasks.base', text: baseYaml }],
    canvases: [{ path: 'Arch.canvas', text: canvasJson }],
  })

  // Standalone .base page: table, kanban swimlanes, calendar, and ZERO leak of Private.md
  const baseHtml = site.page('Tasks.base')!
  assert.match(baseHtml, /class="site-base"/)
  assert.match(baseHtml, /data-sb-tab="0"/)
  assert.match(baseHtml, /data-sb-tab="1"/)
  assert.match(baseHtml, /data-sb-tab="2"/)
  assert.match(baseHtml, /sb-lanes/)
  assert.match(baseHtml, /sb-cal-grid/)
  assert.match(baseHtml, /href="\/site\/v\/Pub\/TaskA"/)
  assert.doesNotMatch(baseHtml, /Private|TOP SECRET/)

  // Standalone .canvas page: group, markdown text, published file node, image attachment, edge label, and ZERO leak of Private.md body
  const canvasHtml = site.page('Arch.canvas')!
  assert.match(canvasHtml, /class="site-canvas"/)
  assert.match(canvasHtml, /Architecture/)
  assert.match(canvasHtml, /<strong>Frontend<\/strong> card/)
  assert.match(canvasHtml, /Public task body/)
  assert.match(canvasHtml, /<img src="\/site\/v\/file\/c{64}"/)
  assert.match(canvasHtml, /syncs/)
  assert.doesNotMatch(canvasHtml, /TOP SECRET/)

  // Embedded .base, .canvas, and ```base inside published note
  const noteHtml = site.page('Pub/TaskA')!
  assert.match(noteHtml, /class="site-base"/)
  assert.match(noteHtml, /class="site-canvas"/)
  assert.match(noteHtml, /class="sb-list"/)

  // Security headers on /site/* HTML responses
  const res = await serveSite(new Request('https://x/site/v/Tasks.base'), '/Tasks.base', site, () => null, async () => 'secret')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer')
  assert.match(res.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/)

  // Privacy: searchJson and rss must never leak raw .canvas JSON, unpublished filenames, or raw .base YAML
  const searchOut = site.searchJson()
  assert.doesNotMatch(searchOut, /Private\.md|TOP SECRET|file\.inFolder/)
  assert.match(searchOut, /Frontend card/)
  const rssOut = site.rss('https://x')
  assert.doesNotMatch(rssOut, /Private\.md|TOP SECRET|file\.inFolder/)
})

test('site .base/.canvas hardening: no CSS url injection, publish:false blocks embeds, eager custom cover image registration', () => {
  const site = new Site({
    base: '/site/v',
    settings: { enabled: true, includeFolders: ['Pub'], lang: 'en' },
    attachments: new Map([['custom-thumb.png', 'd'.repeat(64)]]),
    notes: [
      {
        path: 'Pub/Card.md',
        text: "---\nphoto: '[[custom-thumb.png]]'\n---\n![[Hidden.base]]\n![[Hidden.canvas]]\n![[Gallery.base]]",
      },
      {
        path: 'Pub/EvilUrl.md',
        text: "---\nphoto: \"https://example.com/a.png');background:url(evil)\"\n---\nBody",
      },
    ],
    bases: [
      { path: 'Pub/Gallery.base', text: 'views:\n  - type: cards\n    name: Cards\n    image: photo\n' },
      { path: 'Pub/Hidden.base', text: 'publish: false\nviews:\n  - type: list\n    name: SecretBase\n' },
    ],
    canvases: [
      {
        path: 'Pub/Hidden.canvas',
        text: JSON.stringify({ properties: { publish: false }, nodes: [{ id: '1', type: 'text', x: 0, y: 0, width: 100, height: 100, text: 'HIDDEN CANVAS' }], edges: [] }),
      },
    ],
  })

  // Custom .base image property is registered eagerly before any page() call (cold DO wake safe)
  assert.equal(site.files.has('d'.repeat(64)), true)
  // publish: false blocks both standalone routes AND inline ![[...]] embeds
  assert.equal(site.page('Pub/Hidden.base'), null)
  assert.equal(site.page('Pub/Hidden.canvas'), null)
  const cardPage = site.page('Pub/Card')!
  assert.doesNotMatch(cardPage, /HIDDEN CANVAS|SecretBase/)
  // Card covers render as <img> instead of inline CSS url(...) — no CSS injection
  const galleryHtml = site.page('Pub/Gallery.base')!
  assert.doesNotMatch(galleryHtml, /background-image:url/)
  assert.match(galleryHtml, /<div class="sb-card-cover"><img src="\/site\/v\/file\/d{64}"/)
})
