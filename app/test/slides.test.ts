import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitSlides } from '../src/renderer/src/slidesText.ts'

test('slides split at --- lines, not inside code blocks', () => {
  assert.deepEqual(splitSlides('# One\ntext\n---\n# Two\n```\n---\n```\n---\n\n---\n# Three'), ['# One\ntext', '# Two\n```\n---\n```', '# Three'])
  assert.deepEqual(splitSlides(''), [''])
})
