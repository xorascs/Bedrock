import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findInlineMath, renderMath } from '../src/renderer/src/math.ts'

test('finds formulas, not dollar amounts', () => {
  assert.deepEqual(findInlineMath('a $x^2$ b', 2), { to: 7, tex: 'x^2', display: false })
  assert.deepEqual(findInlineMath('$$\\sum_i i$$', 0), { to: 12, tex: '\\sum_i i', display: true })
  assert.equal(findInlineMath('costs $5 and $10', 6), null) // closing $ followed by a digit
  assert.equal(findInlineMath('$ x$', 0), null) // space after the opening $
  assert.equal(findInlineMath('$x $', 0), null) // space before the closing $
  assert.equal(findInlineMath('$x', 0), null)
  assert.deepEqual(findInlineMath('$a \\$ b$', 0)?.tex, 'a \\$ b') // escaped dollar inside
})

test('renders TeX, and errors without throwing', () => {
  assert.match(renderMath('\\frac{a}{b}', false), /class="katex"/)
  assert.match(renderMath('x', true), /katex-display/)
  assert.match(renderMath('\\frac{', false), /katex-error|ParseError/)
})
