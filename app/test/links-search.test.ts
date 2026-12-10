import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGraph, findSubpathLine, headings, linkMention, linkingLines, mentionLines, relink, resolveLink, splitTarget } from '../src/renderer/src/links.ts'
import { fuzzyScore, parseQuery, type SearchNote } from '../src/renderer/src/search.ts'

const notes = [
  { id: 'a', path: 'Art/Palette.md' },
  { id: 'b', path: 'Neo.md' },
]

test('renaming rewrites every link form that points at the note, and only those', () => {
  const pointsHere = (t: string) => resolveLink(t, notes)?.id === 'a'
  const text = 'See [[Palette]], [[Art/Palette#Warm|colours]], ![[Palette^b1]], [x](Art/Palette.md#Top) and [[Neo]].'
  assert.equal(
    relink(text, pointsHere, 'Colours', 'Art/Colours.md'),
    'See [[Colours]], [[Colours#Warm|colours]], ![[Colours^b1]], [x](Art/Colours.md#Top) and [[Neo]].',
  )
  assert.equal(relink('[[Palette]]', pointsHere, 'Two words', 'Two words.md'), '[[Two words]]')
  assert.equal(relink('[a](Art/Palette.md)', pointsHere, 'Two words', 'Two words.md'), '[a](Two%20words.md)')
  const withImg = [...notes, { id: 'c', path: 'Img/pic.png' }]
  assert.equal(
    relink('![pic](Img/pic.png) and [web](https://example.com/pic.png)', (t) => resolveLink(t, withImg)?.id === 'c', 'photo.png', 'Img/photo.png'),
    '![pic](Img/photo.png) and [web](https://example.com/pic.png)',
  )
})

test('backlinks and unlinked mentions', () => {
  const text = 'intro\nlinks [[Palette]]\nmentions palette here\npalettes do not count'
  assert.deepEqual(linkingLines(text, 'a', notes), [1])
  assert.deepEqual(mentionLines(text, 'Palette'), [2])
  assert.equal(linkMention('mentions palette here', 'Palette'), 'mentions [[Palette|palette]] here')
  assert.equal(linkMention('Palette first', 'Palette'), '[[Palette]] first')
})

test('outline skips code blocks', () => {
  assert.equal(headings('# A [[Low-Poly]] and [[x|**y**]] `z`')[0].text, 'A Low-Poly and y z')
  assert.deepEqual(headings('# One\n```\n# not a heading\n```\n## Two ##'), [
    { level: 1, text: 'One', line: 0 },
    { level: 2, text: 'Two', line: 4 },
  ])
})

const note = (path: string, text: string, tags: string[] = [], props: Record<string, unknown> = {}): SearchNote => ({ id: path, path, text, tags, props })
const vault = [
  note('Daily/2026-12-05.md', 'Meeting with the team\n- [ ] call Bob\n- [x] email Ann', ['work/meetings'], { status: 'Draft' }),
  note('Ideas.md', 'Happy cat photos\n## Garden\nplant flowers', ['home'], { status: 'Published', rating: 5 }),
]
const find = (q: string) => vault.filter(parseQuery(q)!.test).map((n) => n.path)

test('search operators', () => {
  assert.deepEqual(find('meeting team'), ['Daily/2026-12-05.md'])
  assert.deepEqual(find('meeting OR garden'), ['Daily/2026-12-05.md', 'Ideas.md'])
  assert.deepEqual(find('-meeting'), ['Ideas.md'])
  assert.deepEqual(find('"happy cat"'), ['Ideas.md'])
  assert.deepEqual(find('"cat happy"'), [])
  assert.deepEqual(find('file:ideas'), ['Ideas.md'])
  assert.deepEqual(find('path:Daily/'), ['Daily/2026-12-05.md'])
  assert.deepEqual(find('tag:#work'), ['Daily/2026-12-05.md']) // nested work/meetings counts
  assert.deepEqual(find('tag:meet'), [])
  assert.deepEqual(find('task-todo:call'), ['Daily/2026-12-05.md'])
  assert.deepEqual(find('task-todo:email'), [])
  assert.deepEqual(find('task-done:email'), ['Daily/2026-12-05.md'])
  assert.deepEqual(find('line:"plant flowers"'), ['Ideas.md'])
  assert.deepEqual(find('match-case:happy'), [])
  assert.deepEqual(find('/\\d{4}-\\d{2}/'), ['Daily/2026-12-05.md'])
  assert.deepEqual(find('[rating]'), ['Ideas.md'])
  assert.deepEqual(find('[status:Draft OR Published]'), ['Daily/2026-12-05.md', 'Ideas.md'])
  assert.deepEqual(find('[status:draft]'), ['Daily/2026-12-05.md'])
  assert.equal(parseQuery('   '), null)
})

test('fuzzy matching prefers word starts and adjacent letters', () => {
  assert.equal(fuzzyScore('xyz', 'Palette'), null)
  assert.ok(fuzzyScore('pal', 'Art/Palette')! > fuzzyScore('pal', 'Spare all')!)
})

test('embeds take the heading section or the block', async () => {
  const { extractSection } = await import('../src/renderer/src/links.ts')
  const text = '# A\nintro\n## B\nb text ^b1\n### C\nc text\n## D\nd\n- x\n- y\n\n^list\n# E\n## B\nother b'
  assert.equal(extractSection(text, '#B'), '## B\nb text ^b1\n### C\nc text')
  assert.equal(extractSection(text, '#A#B'), '## B\nb text ^b1\n### C\nc text')
  assert.equal(extractSection(text, '#E#B'), '## B\nother b')
  assert.equal(extractSection(text, '^b1'), 'b text')
  assert.equal(extractSection(text, '#^b1'), 'b text')
  assert.equal(extractSection(text, '^list'), '- x\n- y')
  assert.equal(extractSection(text, '#^list'), '- x\n- y')
  assert.equal(extractSection(text, '#Nope'), null)
  assert.equal(extractSection(text, ''), text)
  assert.equal(findSubpathLine(text, '#E#B'), 13)
  assert.equal(findSubpathLine(text, '#^b1'), 3)
  assert.equal(findSubpathLine(text, '#^list'), 11)
  assert.deepEqual(splitTarget('Note#H1#H2|Alias'), { target: 'Note', sub: '#H1#H2' })
  assert.deepEqual(splitTarget('#Local'), { target: '', sub: '#Local' })
  assert.deepEqual(splitTarget('Note#^b1'), { target: 'Note', sub: '#^b1' })
})

test('graph note nodes carry tags for tag:#x colour groups', () => {
  const g = buildGraph(
    [{ id: 'a', path: 'A.md', text: 'hello #work/dev', tags: ['proj'] }],
    { search: '', tags: true, existingOnly: false, orphans: true },
  )
  const noteNode = g.nodes.find((n) => n.id === 'a')!
  assert.deepEqual(noteNode.tags?.sort(), ['proj', 'work/dev'])

  // Local graph incoming / outgoing / neighborLinks filtering
  const trio = [
    { id: 'in', path: 'In.md', text: '[[Center]] [[Out]]', tags: [] },
    { id: 'center', path: 'Center.md', text: '[[Out]]', tags: [] },
    { id: 'out', path: 'Out.md', text: '', tags: [] },
  ]
  const outOnly = buildGraph(trio, { search: '', tags: false, existingOnly: true, orphans: true }, { id: 'center', depth: 1, incoming: false, outgoing: true })
  assert.deepEqual(outOnly.nodes.map((n) => n.id).sort(), ['center', 'out'])
  const noNeighbors = buildGraph(trio, { search: '', tags: false, existingOnly: true, orphans: true }, { id: 'center', depth: 1, neighborLinks: false })
  assert.ok(!noNeighbors.links.some((l) => l.source === 'in' && l.target === 'out'))
})

test('noteDisplayTitle, Folder Notes resolution, and Graph custom titles', async () => {
  const { findFolderNote, noteDisplayTitle, resolveLink } = await import('../src/renderer/src/links.ts')
  const body = '---\ntitle: YAML Title\n---\n# Heading One\nBody'
  assert.equal(noteDisplayTitle('Docs/slug.md', body, 'filename', 'YAML Title'), 'slug')
  assert.equal(noteDisplayTitle('Docs/slug.md', body, 'title', 'YAML Title'), 'YAML Title')
  assert.equal(noteDisplayTitle('Docs/slug.md', body, 'h1', 'YAML Title'), 'Heading One')
  assert.equal(noteDisplayTitle('Docs/slug.md', body, 'auto', 'YAML Title'), 'YAML Title')
  assert.equal(noteDisplayTitle('Docs/slug.md', '# Only H1\nText', 'auto'), 'Only H1')
  assert.equal(noteDisplayTitle('Docs/slug.md', 'No heading', 'auto'), 'slug')
  assert.equal(noteDisplayTitle('Docs/board.canvas', '# Ignored', 'h1'), 'board.canvas')

  const vaultNotes = [
    { id: 'w', path: 'Work/Notes/Notes.md' },
    { id: 'p', path: 'Personal/Notes/Notes.md' },
    { id: 'i', path: 'Projects/index.md' },
  ]
  assert.equal(findFolderNote('Work/Notes/', vaultNotes)?.id, 'w')
  assert.equal(findFolderNote('Projects/', vaultNotes)?.id, 'i')
  assert.equal(resolveLink('Personal/Notes', vaultNotes)?.id, 'p')
  assert.equal(resolveLink('Projects', vaultNotes)?.id, 'i')

  const g = buildGraph(
    [{ id: '1', path: 'a.md', text: '# Custom Node', tags: [] }],
    { search: '', tags: false, existingOnly: true, orphans: true, titleOf: (n) => noteDisplayTitle(n.path, n.text, 'h1') },
  )
  assert.equal(g.nodes[0].name, 'Custom Node')
})

test('smart relink updates .base file.inFolder/file.hasLink filters and renames headings with links', async () => {
  const { relinkBaseFolder, relinkBaseLinks, relinkHeading, relinkMarkdownBaseBlocks, renameHeadingLine, resolveLink } = await import(
    '../src/renderer/src/links.ts'
  )

  // .base file.inFolder updates exact folder and subfolders, preserving quote style
  const baseYaml = `filters:\n  and:\n    - file.inFolder("Projects")\n    - file.inFolder('Projects/Alpha/')\n    - file.inFolder("ProjectsOther")\n    - file.hasLink("Spec")\n    - file.hasLink('[[Art/Spec.md]]')\nformulas:\n  ref: link("Spec")\n`
  const afterFolder = relinkBaseFolder(baseYaml, 'Projects/', 'Archive/Work/')
  assert.ok(afterFolder.includes('file.inFolder("Archive/Work")'))
  assert.ok(afterFolder.includes("file.inFolder('Archive/Work/Alpha')"))
  assert.ok(afterFolder.includes('file.inFolder("ProjectsOther")'), 'Sibling folder with shared prefix must not change')

  const vaultFiles = [{ id: 's', path: 'Art/Spec.md' }, { id: 'o', path: 'Other.md' }]
  const pointsSpec = (t: string) => resolveLink(t, vaultFiles)?.id === 's'
  const afterFile = relinkBaseLinks(afterFolder, pointsSpec, 'DesignDoc', 'Art/DesignDoc.md')
  assert.ok(afterFile.includes('file.hasLink("DesignDoc")'))
  assert.ok(afterFile.includes("file.hasLink('[[Art/DesignDoc.md]]')"))
  assert.ok(afterFile.includes('link("DesignDoc")'))

  // Embedded ```base block inside Markdown note updates without touching normal prose
  const md = 'Prose file.inFolder("Projects")\n```base\nfilters: file.inFolder("Projects")\n```\n'
  const mdUpdated = relinkMarkdownBaseBlocks(md, (y) => relinkBaseFolder(y, 'Projects/', 'Work/'))
  assert.ok(mdUpdated.startsWith('Prose file.inFolder("Projects")\n'))
  assert.ok(mdUpdated.includes('filters: file.inFolder("Work")'))

  // Heading rename preserves block ID and distinguishes duplicate headings by ancestor path
  const docText = ['# Part 1', '## Details', 'See [[#Part 2#Details]] and [[#Details]]', '# Part 2', '## Details ^h2', 'Body'].join('\n')
  const r2 = renameHeadingLine(docText, 4, 'Specs')!
  assert.equal(r2.oldTitle, 'Details')
  assert.deepEqual(r2.ancestorPath, ['Part 2', 'Details'])
  assert.equal(r2.isFirstMatch, false)
  assert.ok(r2.text.includes('## Specs ^h2'), 'Trailing ^h2 block id must stay intact')

  // Same-note relink updates #Part 2#Details but leaves flat #Details (which points to Part 1's Details) alone
  const sameRes = relinkHeading(r2.text, {
    isSameNote: true,
    pointsHere: pointsSpec,
    oldTitle: r2.oldTitle,
    newTitle: r2.newTitle,
    ancestorPath: r2.ancestorPath,
    isFirstMatch: r2.isFirstMatch,
  })
  assert.ok(sameRes.text.includes('[[#Part 2#Specs]]'))
  assert.ok(sameRes.text.includes('[[#Details]]'))

  // First-match heading rename updates flat, hierarchical, embed, alias, and Markdown links across other notes
  const r1 = renameHeadingLine(docText, 0, 'Overview')!
  assert.equal(r1.isFirstMatch, true)
  const otherNote = 'Links: [[Spec#Part 1]], [[Art/Spec#Part 1|Alias]], ![[Spec#Part 1#Details]], [md](Art/Spec.md#Part%201), [[Other#Part 1]]'
  const otherRes = relinkHeading(otherNote, {
    isSameNote: false,
    pointsHere: pointsSpec,
    oldTitle: r1.oldTitle,
    newTitle: r1.newTitle,
    ancestorPath: r1.ancestorPath,
    isFirstMatch: r1.isFirstMatch,
  })
  assert.equal(otherRes.count, 4)
  assert.equal(
    otherRes.text,
    'Links: [[Spec#Overview]], [[Art/Spec#Overview|Alias]], ![[Spec#Overview#Details]], [md](Art/Spec.md#Overview), [[Other#Part 1]]',
  )
})

test('linkResolver matches resolveLink across repeated, missing, and relative targets', async () => {
  const { linkResolver } = await import('../src/renderer/src/links.ts')
  const tree = [
    { id: '1', path: 'A/Sub.md' },
    { id: '2', path: 'B/Sub.md' },
    { id: '3', path: 'Root.md' },
  ]
  const resolve = linkResolver(tree)
  for (const [target, from] of [
    ['Root', 'A/Note.md'],
    ['Root', 'B/Note.md'],
    ['Missing', 'A/Note.md'],
    ['Missing', 'A/Note.md'],
    ['./Sub', 'A/Note.md'],
    ['./Sub', 'B/Note.md'],
    ['../A/Sub', 'B/Note.md'],
  ] as const) {
    assert.equal(resolve(target, from)?.id, resolveLink(target, tree, from)?.id)
  }
})
