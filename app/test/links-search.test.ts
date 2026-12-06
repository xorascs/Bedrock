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
