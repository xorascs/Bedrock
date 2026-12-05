import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderGroups, orderRows, parseBase, parseCoords, placeCard, runView } from '../src/renderer/src/bases/base.ts'
import { appendTo, buildCond, fromTree, moveWithin, parseCond, removeAt, toTree, updateAt } from '../src/renderer/src/bases/filters.ts'
import { display, evaluate, type Env, type FileInfo } from '../src/renderer/src/bases/expr.ts'

const file = (path: string, props: Record<string, unknown> = {}, extra: Partial<FileInfo> = {}): FileInfo => ({
  path, ctime: Date.UTC(2025, 0, 1), mtime: Date.UTC(2025, 5, 1), size: 100, tags: [], links: [], embeds: [], props, ...extra,
})
const files = [
  file('Books/Dune.md', { status: 'read', rating: 5, price: 12.5, finished: '2025-03-01', author: '[[Frank Herbert]]' }, { tags: ['book', 'scifi'] }),
  file('Books/Solaris.md', { status: 'reading', rating: 4, price: 8 }, { tags: ['book/classic'], links: ['Books/Dune.md'] }),
  file('Books/Emma.md', { status: 'todo', price: 3 }, { tags: ['book'] }),
  file('Inbox.md', {}),
  file('cover.png'),
]
const env = (row: FileInfo, vars?: Record<string, unknown>): Env => ({
  row, formula: () => null, resolve: (t) => files.find((f) => f.path.replace(/\.md$/, '') === t || f.path.endsWith(`/${t}.md`))?.path ?? null,
  backlinks: (p) => files.filter((f) => f.links.includes(p)).map((f) => f.path), file: (p) => files.find((f) => f.path === p), vars,
})
const run = (src: string, row = files[0]) => evaluate(src, env(row))

test('expressions: properties, file fields, operators', () => {
  assert.equal(run('status == "read" && rating >= 5'), true)
  assert.equal(run('note.price * 2 + 1'), 26)
  assert.equal(run('file.name'), 'Dune.md')
  assert.equal(run('file.basename + " (" + file.folder + ")"'), 'Dune (Books)')
  assert.equal(run('file.ext == "md" && !file.hasTag("draft")'), true)
  assert.equal(run('file.hasTag("book")', files[1]), true) // nested tag book/classic
  assert.equal(run('file.inFolder("Books")'), true)
  assert.equal(run('file.hasLink("Dune")', files[1]), true)
  assert.equal(display(run('file.backlinks')), 'Solaris')
  assert.equal(run('author == "Frank Herbert"'), true) // [[link]] properties compare by name
  assert.equal(run('missing.isEmpty()'), true)
  assert.equal(run('if(rating > 4, "★", "")'), '★')
  assert.equal(run('price.toFixed(1)'), '12.5')
  assert.equal(run('(price / 3).round(2)'), 4.17)
})

test('expressions: dates, lists, strings, regex', () => {
  assert.equal(run('finished < date("2025-04-01")'), true)
  assert.equal(display(run('finished + "1 month"')), '2025-04-01')
  assert.equal(run('finished.year'), 2025)
  assert.equal(run('(date("2025-03-08") - finished) / 86400000'), 7)
  assert.equal(run('finished.format("DD.MM.YYYY")'), '01.03.2025')
  assert.deepEqual(run('[1, 2, 3, 4].filter(value > 1).map(value * 10)'), [20, 30, 40])
  assert.equal(run('[1, 2, 3].reduce(acc + value, 0)'), 6)
  assert.equal(run('file.tags.contains("#scifi")'), true)
  assert.equal(run('"a,b,c".split(",").length'), 3)
  assert.equal(run('/^Du/.matches(file.basename)'), true)
  assert.equal(run('"hello world".title()'), 'Hello World')
  assert.throws(() => run('rating >'), /оборвалось/)
  assert.throws(() => run('nope()'), /Неизвестная функция/)
})

test('a base: filters, formulas, sort, group, limit, summaries', () => {
  const { config, error } = parseBase(`
filters:
  and:
    - file.inFolder("Books")
formulas:
  cost: price * 2
  label: 'file.basename + ": " + formula.cost'
  loop: formula.loop + 1
views:
  - type: table
    name: All
    order: [file.basename, status, formula.cost, formula.loop]
    sort:
      - property: price
        direction: DESC
    summaries:
      formula.cost: Sum
      status: Unique
  - type: cards
    name: Grouped
    groupBy:
      property: rating
      direction: DESC
    filters:
      not:
        - status == "todo"
    limit: 1
`)
  assert.equal(error, undefined)
  const all = runView(config, config.views[0], { files, resolve: () => null })
  assert.deepEqual(all.columns, ['file.basename', 'note.status', 'formula.cost', 'formula.loop'])
  assert.deepEqual(all.groups[0].rows.map((r) => r.values['file.basename']), ['Dune', 'Solaris', 'Emma'])
  assert.equal(all.groups[0].rows[0].values['formula.cost'], 25)
  assert.equal(all.groups[0].rows[0].values['formula.loop'], null) // a formula using itself is empty, not a hang
  assert.equal(all.summaries['formula.cost'], 47)
  assert.equal(all.summaries['note.status'], 3)

  const grouped = runView(config, config.views[1], { files, resolve: () => null })
  assert.equal(grouped.total, 2)
  assert.equal(grouped.groups.length, 1) // limit 1 applies before grouping
  assert.equal(grouped.groups[0].key, 5)

  assert.match(parseBase('views: [').error ?? '', /YAML/)
  assert.equal(parseBase('').config.views[0].type, 'table')
})

test('expressions: random(), escapeHTML()', () => {
  const r = run('random()') as number
  assert.ok(r >= 0 && r < 1)
  assert.equal(run('escapeHTML("<b>Tom & \'Jerry\'</b>")'), '&lt;b&gt;Tom &amp; &#39;Jerry&#39;&lt;/b&gt;')
})

test('groups: manual order, empty kanban columns, card order, coordinates', () => {
  const g = (key: unknown, n = 1) => ({ key, rows: Array.from({ length: n }) })
  const groups = [g('a'), g('b'), g(3)]
  assert.deepEqual(orderGroups(groups, ['3', 'a'], false, (k) => g(k, 0)).map((x) => x.key), [3, 'a', 'b'])
  assert.deepEqual(orderGroups(groups, ['new', 'b'], true, (k) => g(k, 0)).map((x) => x.key), ['new', 'b', 'a', 3])
  assert.deepEqual(orderGroups(groups, ['new'], false, (k) => g(k, 0)).map((x) => x.key), ['a', 'b', 3])

  const rows = ['x', 'y', 'z', 'w'].map((path) => ({ file: { path } }))
  assert.deepEqual(orderRows(rows, ['z', 'gone', 'x']).map((r) => r.file.path), ['z', 'x', 'y', 'w'])
  assert.deepEqual(placeCard(['x', 'y', 'z'], 'x', 3), ['y', 'z', 'x']) // down within the column
  assert.deepEqual(placeCard(['x', 'y', 'z'], 'z', 0), ['z', 'x', 'y']) // up
  assert.deepEqual(placeCard(['x', 'y'], 'new', 1), ['x', 'new', 'y']) // from another column

  assert.deepEqual(parseCoords([55.75, '37.62']), [55.75, 37.62])
  assert.deepEqual(parseCoords('55.75, 37.62'), [55.75, 37.62])
  assert.deepEqual(parseCoords('[-33.9, 151.2]'), [-33.9, 151.2])
  assert.equal(parseCoords('Moscow'), null)
  assert.equal(parseCoords([100, 0]), null)
})

test('a kanban view keeps empty columns from groupOrder', () => {
  const { config } = parseBase(`
views:
  - type: kanban
    name: Board
    groupBy: { property: status }
    groupOrder: [todo, doing, reading]
    filters: file.inFolder("Books")
`)
  const r = runView(config, config.views[0], { files, resolve: () => null })
  assert.deepEqual(r.groups.map((g) => [g.key, g.rows.length]), [['todo', 1], ['doing', 0], ['reading', 1], ['read', 1]])
})

test('filter tree: YAML shape, edits, simple conditions', () => {
  const yaml = { and: ['file.inFolder("Books")', { or: ['status == "read"', 'rating > 3'] }, { not: ['file.hasTag("draft")'] }] }
  const tree = toTree(yaml)
  assert.deepEqual(fromTree(tree), yaml)
  assert.deepEqual(toTree('a == 1'), { kind: 'group', mode: 'and', items: [{ kind: 'cond', src: 'a == 1' }] })
  assert.equal(fromTree(toTree(undefined)), undefined)
  assert.deepEqual(fromTree(toTree({ and: ['a'], not: ['b'] })), { and: [{ and: ['a'] }, { not: ['b'] }] })

  assert.deepEqual(fromTree(removeAt(tree, [1, 0])), { and: ['file.inFolder("Books")', { or: ['rating > 3'] }, { not: ['file.hasTag("draft")'] }] })
  assert.deepEqual(fromTree(appendTo(tree, [2], { kind: 'cond', src: 'x' })), { and: [yaml.and[0], yaml.and[1], { not: ['file.hasTag("draft")', 'x'] }] })
  assert.deepEqual(fromTree(moveWithin(tree, [], 0, 3)), { and: [yaml.and[1], yaml.and[2], yaml.and[0]] })
  assert.deepEqual(fromTree(moveWithin(tree, [], 2, 0)), { and: [yaml.and[2], yaml.and[0], yaml.and[1]] })
  assert.deepEqual(fromTree(updateAt(tree, [1], (n) => (n.kind === 'group' ? { ...n, mode: 'and' } : n))), { and: [yaml.and[0], { and: ['status == "read"', 'rating > 3'] }, yaml.and[2]] })

  for (const src of ['status == "read"', 'rating > 3', 'tags.contains("a b")', '!note.title.contains("x")', 'due.isEmpty()', '!due.isEmpty()', 'file.hasTag("book")', '!file.inFolder("Archive")', 'file.name.startsWith("2025")']) {
    const c = parseCond(src)
    assert.ok(c, src)
    assert.equal(buildCond(c), src)
  }
  assert.deepEqual(parseCond("status != 'it\\'s'"),{ property: 'status', op: '!=', value: "it's" })
  assert.equal(parseCond('a > 1 && b'), null)
  assert.equal(parseCond('status.hasTag("x")'), null)
  assert.equal(buildCond({ property: 'status', op: '==', value: 'say "hi"' }), 'status == "say \\"hi\\""')
})
