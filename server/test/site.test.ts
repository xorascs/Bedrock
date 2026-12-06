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
