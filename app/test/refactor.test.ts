import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deleteProperty, nestTag, renameProperty, renameTag, sortTagTree, tagTree, vaultProperties } from '../src/renderer/src/vaultRefactor.ts'
import { moveSection } from '../src/renderer/src/outline.ts'
import { countCharacters, countWords } from '../src/renderer/src/wordCount.ts'
import { extractReplacement, fillComposerTemplate, mergeInto } from '../src/renderer/src/composerLogic.ts'

test('renaming a tag: inline, nested, frontmatter list and string, not in code', () => {
  const text = '---\ntags: [Work, work/meetings, home]\ntitle: x\n---\n#work and #work/meetings, #workshop\n`#work` ## Heading\n```\n#work\n```'
  assert.equal(
    renameTag(text, 'work', 'job'),
    '---\ntags: [job, job/meetings, home]\ntitle: x\n---\n#job and #job/meetings, #workshop\n`#work` ## Heading\n```\n#work\n```',
  )
  assert.equal(renameTag('---\ntags: a b\n---\nx', 'a', 'c'), '---\ntags: c b\n---\nx')
  assert.equal(renameTag('---\ntags:\n  - a\n  - b\n---\n', 'a', 'b'), '---\ntags:\n  - b\n---\n') // merged, no duplicate
  assert.equal(renameTag('no tags', 'a', 'b'), 'no tags')
})

test('nesting a tag by drag', () => {
  assert.equal(nestTag('a/b', 'c'), 'c/b')
  assert.equal(nestTag('a/b', ''), 'b')
  assert.equal(nestTag('a', 'a/x'), null)
})

test('tag tree counts notes with the tag or a nested one', () => {
  const tree = sortTagTree(tagTree([['a/b', 'a'], ['A/c'], ['z']]), 'count')
  assert.deepEqual(
    tree.map((n) => [n.tag, n.count, n.children.map((c) => [c.tag, c.count])]),
    [['a', 2, [['a/b', 1], ['a/c', 1]]], ['z', 1, []]],
  )
})

test('renaming a property keeps value and order', () => {
  assert.equal(renameProperty('---\na: 1\nold: [x, y]\nb: 2\n---\nbody', 'old', 'new'), '---\na: 1\nnew: [x, y]\nb: 2\n---\nbody')
  assert.equal(renameProperty('---\nold: 1\nnew: 2\n---\n', 'old', 'new'), '---\nold: 1\nnew: 2\n---\n')
  assert.equal(renameProperty('body', 'old', 'new'), 'body')
  assert.equal(deleteProperty('---\na: 1\nold: 2\n---\nbody', 'old'), '---\na: 1\n---\nbody')
  assert.equal(deleteProperty('---\nonly: 1\n---\nbody', 'only'), 'body')
})

test('vault properties with types', () => {
  const list = vaultProperties([{ due: '2024-01-01', n: 1 }, { due: '2024-02-01', n: 'x' }, { n: 2 }], { n: 'text' })
  assert.deepEqual(list, [
    { name: 'due', count: 2, type: 'date' },
    { name: 'n', count: 3, type: 'text' },
  ])
})

test('moving outline sections', () => {
  const text = '# A\na\n## A1\na1\n# B\nb\n'
  assert.equal(moveSection(text, 4, 0, 'before'), '# B\nb\n# A\na\n## A1\na1\n')
  assert.equal(moveSection(text, 0, 4, 'after'), '# B\nb\n# A\na\n## A1\na1\n')
  assert.equal(moveSection(text, 2, 4, 'after'), '# A\na\n# B\nb\n## A1\na1\n')
  assert.equal(moveSection(text, 0, 2, 'after'), text) // into itself
  assert.equal(moveSection(text, 1, 4, 'after'), text) // not a heading
})

test('word count with CJK', () => {
  assert.equal(countWords('---\ntitle: x y\n---\nHello, world — ok!'), 3)
  assert.equal(countWords('日本語のテキスト and more'), 10)
  assert.equal(countWords('Привет мир 123'), 3)
  assert.equal(countCharacters('ab\ncd'), 4)
})

test('note composer', () => {
  assert.equal(fillComposerTemplate('', { content: 'c', fromTitle: 'f', newTitle: 'n' }), 'c')
  assert.equal(fillComposerTemplate('From [[{{fromTitle}}]]: {{content}} → {{ newTitle }}', { content: 'c', fromTitle: 'f', newTitle: 'n' }), 'From [[f]]: c → n')
  const target = '---\ntags: [a]\n---\nTarget\n'
  const source = '---\ntags: [b]\nx: 1\n---\nSource\n'
  const vars = { fromTitle: 'S', newTitle: 'T' }
  const merged = '---\ntags:\n  - a\n  - b\nx: 1\n---\n'
  assert.equal(mergeInto(target, source, 'append', '', vars), `${merged}Target\n\nSource\n`)
  assert.equal(mergeInto(target, source, 'prepend', '', vars), `${merged}Source\n\nTarget\n`)
  assert.equal(mergeInto('', 'Only', 'append', '', vars), 'Only\n')
  assert.equal(extractReplacement('embed', 'N'), '![[N]]')
})
