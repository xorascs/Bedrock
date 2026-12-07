import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monthGrid, newNoteDefaults, orderGroups, orderRows, parseBase, parseCoords, placeCard, replaceCodeBlock, runView, splitSwimlanes, toCalendarDay } from '../src/renderer/src/bases/base.ts'
import { appendTo, buildCond, fromTree, moveWithin, parseCond, removeAt, toTree, updateAt } from '../src/renderer/src/bases/filters.ts'
import { display, Duration, evaluate, formatDate, Rich, type Env, type FileInfo } from '../src/renderer/src/bases/expr.ts'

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

test('cards view evaluates formula cover image even when not in column order', () => {
  const { config } = parseBase(`
formulas:
  cover: '"https://example.com/" + file.basename + ".png"'
views:
  - type: cards
    name: Gallery
    image: formula.cover
    order: [file.name]
    filters: file.inFolder("Books")
`)
  const r = runView(config, config.views[0], { files, resolve: () => null })
  assert.equal(r.groups[0].rows[0].values['formula.cover'], 'https://example.com/Dune.png')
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

test('phase 3: durations, rich values, moment tokens', () => {
  const d = run('date("2025-03-08 06:30") - finished')
  assert.ok(d instanceof Duration)
  assert.equal(run('(date("2025-03-08") - finished).days'), 7)
  assert.equal(display(d), '7d 6h 30m')
  assert.equal(display(run('finished + duration("2d")')), '2025-03-03')
  assert.equal(run('duration("1h") > duration("30m")'), true)
  const img = run('image(author)')
  assert.ok(img instanceof Rich && img.kind === 'image' && img.src === 'Frank Herbert')
  assert.equal((run('icon("star")') as Rich).kind, 'icon')
  const at = new Date(2025, 2, 1, 15, 4, 5)
  assert.equal(formatDate(at, 'YYYY-MM-DD HH:mm:ss'), '2025-03-01 15:04:05')
  assert.equal(formatDate(at, '[Q]Q, DDDD, hh:mm A, d, E, w'), 'Q1, 060, 03:04 PM, 6, 6, 9')
  assert.equal(formatDate(new Date(2025, 0, 2), 'Do'), formatDate(new Date(2025, 0, 2), 'Do')) // locale dependent, no throw
})

test('phase 3: group summaries, new-note defaults, code block write-back', () => {
  const { config } = parseBase(`
views:
  - type: table
    name: T
    filters:
      and:
        - file.inFolder("Books")
        - 'status == "todo"'
        - file.hasTag("book")
        - or: ['rating == 1', 'rating == 2']
    groupBy: { property: status }
    summaries: { price: Sum }
`)
  const r = runView(config, { ...config.views[0], filters: 'file.inFolder("Books")' }, { files, resolve: () => null })
  assert.deepEqual(r.groups.map((g) => g.summaries?.['note.price']), [12.5, 8, 3])
  assert.deepEqual(newNoteDefaults(config, config.views[0]), { folder: 'Books', props: { status: 'todo', tags: ['book'] } })
  const note = 'Intro\n\n```base\nviews: []\n```\n\nEnd'
  assert.equal(replaceCodeBlock(note, 'base', 'views: []\n', 'filters: x\nviews: []\n'), 'Intro\n\n```base\nfilters: x\nviews: []\n```\n\nEnd')
  assert.equal(replaceCodeBlock(note, 'base', 'other', 'x'), null)
})

test('bases upgrades: calendar view, swimlanes, and view template config', () => {
  const { config } = parseBase(`
views:
  - type: calendar
    name: Schedule
    dateProperty: finished
    template: Templates/Book.md
  - type: kanban
    name: Board
    groupBy: { property: status }
    swimlaneBy: author
`)
  assert.equal(config.views[0].type, 'calendar')
  assert.equal(config.views[0].dateProperty, 'finished')
  assert.equal(config.views[0].template, 'Templates/Book.md')

  const calRes = runView(config, config.views[0], { files, resolve: () => null })
  const duneRow = calRes.groups[0].rows.find((r) => r.file.path === 'Books/Dune.md')!
  assert.equal(toCalendarDay(duneRow.values['note.finished']), '2025-03-01')
  assert.equal(toCalendarDay('2025-02-30'), null)
  assert.equal(toCalendarDay(new Date(2025, 2, 15).getTime()), '2025-03-15')

  const grid = monthGrid(2025, 2) // March 2025 starts Saturday -> 6 cells before + 31 days -> 42 cells (6 weeks)
  assert.equal(grid.length, 42)
  assert.equal(grid[0].date, '2025-02-24')
  assert.equal(grid[5].date, '2025-03-01')
  assert.equal(grid[5].inMonth, true)

  const kbRes = runView(config, config.views[1], { files: files.slice(0, 3), resolve: () => null })
  const lanes = splitSwimlanes(kbRes.groups, 'author')
  assert.equal(lanes.length, 2)
  assert.equal(lanes[0].id, 'Frank Herbert')
  assert.equal(lanes[0].count, 1)
  assert.equal(lanes[1].id, '')
  assert.equal(lanes[1].count, 2)
})
