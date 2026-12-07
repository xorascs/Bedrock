import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseQuery } from '../src/renderer/src/search.ts'
import { applyReplaceLine, applyReplaceOne, diffLineSegments, planReplaceInText } from '../src/renderer/src/searchReplace.ts'

test('parseQuery exposes replacePatterns excluding path/file/tag/-not filters', () => {
  const q = parseQuery('path:Work/ tag:#todo -archived "old api"')!
  assert.equal(q.replacePatterns.length, 1)
  assert.equal(q.replacePatterns[0].isRegex, false)

  const filterOnly = parseQuery('path:Work/ tag:#todo [status:draft]')!
  assert.equal(filterOnly.replacePatterns.length, 0)

  const regexQ = parseQuery('path:Docs/ /TODO-(\\d+)/')!
  assert.equal(regexQ.replacePatterns.length, 1)
  assert.equal(regexQ.replacePatterns[0].isRegex, true)
})

test('planReplaceInText supports literal $ signs, regex capture groups, and per-line/per-match apply', () => {
  // Literal replacement must NOT interpret $1 / $&
  const litQ = parseQuery('price')!
  const litPlan = planReplaceInText('Old price is 10\nSecond PRICE is 20', litQ.replacePatterns, '$100')
  assert.equal(litPlan.matches.length, 2)
  assert.equal(litPlan.matches[0].line, 0)
  assert.equal(litPlan.matches[1].line, 1)
  assert.equal(litPlan.nextText, 'Old $100 is 10\nSecond $100 is 20')

  // Replace single match or single line
  assert.equal(applyReplaceOne('Old price is 10\nSecond PRICE is 20', litPlan.matches[0]), 'Old $100 is 10\nSecond PRICE is 20')
  assert.equal(applyReplaceLine('Old price is 10\nSecond PRICE is 20', litPlan.matches, 1), 'Old price is 10\nSecond $100 is 20')

  // Regex replacement expands $1 capture groups and guards zero-length patterns
  const reQ = parseQuery('/TODO-(\\d+)/')!
  const src = 'Fix TODO-42 and TODO-7\nKeep other line'
  const rePlan = planReplaceInText(src, reQ.replacePatterns, 'TASK-$1')
  assert.equal(rePlan.matches.length, 2)
  assert.equal(rePlan.nextText, 'Fix TASK-42 and TASK-7\nKeep other line')

  // Inline diff segments for line 0
  assert.deepEqual(diffLineSegments(src, 0, rePlan.matches), [
    { kind: 'same', text: 'Fix ' },
    { kind: 'del', text: 'TODO-42' },
    { kind: 'ins', text: 'TASK-42' },
    { kind: 'same', text: ' and ' },
    { kind: 'del', text: 'TODO-7' },
    { kind: 'ins', text: 'TASK-7' },
  ])
})
