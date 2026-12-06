import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitSlides } from '../src/renderer/src/slidesText.ts'

test('slides split at --- lines, not inside code blocks', () => {
  assert.deepEqual(splitSlides('# One\ntext\n---\n# Two\n```\n---\n```\n---\n\n---\n# Three'), ['# One\ntext', '# Two\n```\n---\n```', '# Three'])
  assert.deepEqual(splitSlides(''), [''])
})

test('a deck: vertical slides, speaker notes, fragments', async () => {
  const { splitDeck, markFragments } = await import('../src/renderer/src/slidesText.ts')
  const deck = splitDeck('# A\n--\n## A.2\nnote:\nsay hi\n---\n# B')
  assert.deepEqual(deck.map((s) => [s.h, s.v, s.text, s.notes]), [[0, 0, '# A', ''], [0, 1, '## A.2', 'say hi'], [1, 0, '# B', '']])
  assert.equal(markFragments('+ one\n  + two\n- three'), '- <span class="slide-fragment"></span>one\n  - <span class="slide-fragment"></span>two\n- three')
})
