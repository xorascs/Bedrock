import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fold, parseQuery, sortResults, type SearchNote } from '../src/renderer/src/search.ts'

const note = (path: string, text: string, tags: string[] = [], props: Record<string, unknown> = {}): SearchNote => ({ id: path, path, text, tags, props })
const vault = [
  note('Café.md', 'Crème brûlée recipe\n\nmix flour\nand sugar', [], { duration: 3, date: '2024-03-01', empty: [] }),
  note('Ёлка.md', 'Новогодняя ёлка\n# Игрушки\nшары и мишура', ['праздник'], { duration: 10, date: '2023-12-31' }),
  note('Plain.md', 'mix sugar\nflour later\n\nother', [], { duration: '7', status: null }),
]
const find = (q: string, cs = false) => vault.filter(parseQuery(q, cs)!.test).map((n) => n.path)

test('diacritics are ignored, й is kept', () => {
  assert.deepEqual(find('creme brulee'), ['Café.md'])
  assert.deepEqual(find('cafe'), ['Café.md'])
  assert.deepEqual(find('елка'), ['Ёлка.md'])
  assert.equal(fold('Мой'), 'мой')
  assert.notEqual(fold('мой'), fold('мои'))
})

test('groups, nested subqueries and scopes', () => {
  assert.deepEqual(find('(creme OR ёлка) -file:plain'), ['Café.md', 'Ёлка.md'])
  assert.deepEqual(find('line:(mix flour)'), ['Café.md'])
  assert.deepEqual(find('mix flour'), ['Café.md', 'Plain.md'])
  assert.deepEqual(find('block:(sugar flour)'), ['Café.md', 'Plain.md'])
  assert.deepEqual(find('block:(sugar other)'), [])
  assert.deepEqual(find('section:(шары мишура)'), ['Ёлка.md'])
  assert.deepEqual(find('section:(новогодняя шары)'), [])
  assert.deepEqual(find('file:(cafe OR plain)'), ['Café.md', 'Plain.md'])
  assert.deepEqual(find('-(mix OR ёлка)'), [])
  assert.deepEqual(find('tag:праздник'), ['Ёлка.md'])
})

test('case options', () => {
  assert.deepEqual(find('CRÈME', true), [])
  assert.deepEqual(find('ignore-case:CRÈME', true), ['Café.md'])
  assert.deepEqual(find('match-case:crème'), [])
})

test('property comparisons and null', () => {
  assert.deepEqual(find('[duration:<5]'), ['Café.md'])
  assert.deepEqual(find('[duration:>=7]'), ['Ёлка.md', 'Plain.md'])
  assert.deepEqual(find('[date:>=2024-01-01]'), ['Café.md'])
  assert.deepEqual(find('[empty:null]'), ['Café.md'])
  assert.deepEqual(find('[status:null]'), ['Plain.md'])
})

test('hits, relevance and explanation', () => {
  const q = parseQuery('flour -other')!
  assert.ok(q.hit('mix flour'))
  assert.ok(!q.hit('other'))
  assert.equal(q.score(vault[0]), 1)
  assert.ok(parseQuery('cafe')!.score(vault[0]) >= 10) // file name hit
  // OR binds looser than AND, as in Obsidian: a OR ((b -c) [x:<3])
  assert.deepEqual(parseQuery('a OR (b -c) [x:<3]')!.explain, [
    'Любое из условий:',
    '  Текст «a» в тексте или пути файла',
    '  Все условия:',
    '    Все условия:',
    '      Текст «b» в тексте или пути файла',
    '      Исключить:',
    '        Текст «c» в тексте или пути файла',
    '    Свойство «x» меньше 3',
  ])
  assert.deepEqual(parseQuery('line:"a b"')!.explain, ['В одной строке:', '  Фраза «a b»'])
})

test('sorting', () => {
  const list = [
    { path: 'b.md', score: 1 },
    { path: 'a.md', score: 5 },
    { path: 'c.md', score: 1 },
  ]
  const stats = { 'a.md': { ctime: 3, mtime: 1 }, 'b.md': { ctime: 1, mtime: 3 }, 'c.md': { ctime: 2, mtime: 2 } }
  const order = (mode: Parameters<typeof sortResults>[1]) => sortResults(list, mode, stats).map((r) => r.path)
  assert.deepEqual(order('relevance'), ['a.md', 'b.md', 'c.md'])
  assert.deepEqual(order('name-desc'), ['c.md', 'b.md', 'a.md'])
  assert.deepEqual(order('mtime'), ['b.md', 'c.md', 'a.md'])
  assert.deepEqual(order('ctime-asc'), ['b.md', 'c.md', 'a.md'])
})

test('Phase 2 search fixes: tag groups/regex, nested operators, ignore-case regex, highlight', () => {
  const extra = [
    note('Tasks.md', '# Work\n- [ ] call Alice\n- [x] email Bob\n# Home\n- [ ] buy milk', ['work/urgent', 'team']),
    note('Other.md', 'FOO bar baz', ['personal']),
  ]
  const run = (q: string) => extra.filter(parseQuery(q)!.test).map((n) => n.path)
  assert.deepEqual(run('tag:(#work OR #personal)'), ['Tasks.md', 'Other.md'])
  assert.deepEqual(run('tag:/^pers/'), ['Other.md'])
  assert.deepEqual(run('section:(Work task-todo:call)'), ['Tasks.md'])
  assert.deepEqual(run('section:(Home task-todo:call)'), [])
  assert.deepEqual(run('ignore-case:/foo/'), ['Other.md'])
  const hl = parseQuery('bar')!.highlight('FOO bar baz')
  assert.deepEqual(hl, [{ text: 'FOO ', hit: false }, { text: 'bar', hit: true }, { text: ' baz', hit: false }])
})
