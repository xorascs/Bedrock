import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { extractSectionRange, YTextSlice } from '../src/renderer/src/embedRange.ts'

test('extractSectionRange handles whole notes (preserving frontmatter), headings, H1#H2, and inline/standalone ^blocks', () => {
  const note = [
    '---',
    'title: Spec',
    '---',
    '# Intro',
    'Hello world ^p1',
    '',
    '## Details',
    'Detail A',
    'Detail B',
    '',
    '# Part 2',
    '## Details',
    'Second detail',
    '',
    '- item 1',
    '- item 2',
    '',
    '^list-id',
  ].join('\n')

  // Whole note skips frontmatter
  const whole = extractSectionRange(note, '')!
  assert.ok(whole.text.startsWith('# Intro\n'))
  assert.equal(note.slice(0, whole.from), '---\ntitle: Spec\n---\n')

  // Single heading stops before next sibling/higher heading and trims trailing blank separator
  const details1 = extractSectionRange(note, '#Details')!
  assert.equal(details1.text, '## Details\nDetail A\nDetail B')

  // Hierarchical heading path
  const details2 = extractSectionRange(note, '#Part 2#Details')!
  assert.equal(details2.text, '## Details\nSecond detail\n\n- item 1\n- item 2\n\n^list-id')

  // Inline block ID keeps " ^p1" outside the editable range
  const inlineBlock = extractSectionRange(note, '#^p1')!
  assert.equal(inlineBlock.text, 'Hello world')
  assert.equal(note.slice(inlineBlock.to, inlineBlock.to + 4), ' ^p1')

  // Standalone block ID covers only the list above it, keeping "^list-id" intact
  const listBlock = extractSectionRange(note, '#^list-id')!
  assert.equal(listBlock.text, '- item 1\n- item 2')
  assert.ok(note.slice(listBlock.to).includes('^list-id'))

  assert.equal(extractSectionRange(note, '#Nonexistent'), null)
})

test('YTextSlice applies minimal CRDT edits and tracks concurrent peer edits outside and inside the section', () => {
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  const sync = () => {
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB))
  }

  const textA = docA.getText('text')
  textA.insert(0, '---\ntitle: T\n---\n# One\nAlpha ^b1\n\n# Two\nBeta')
  sync()
  const textB = docB.getText('text')

  // Peer A opens an inline embed editor for ^b1 ("Alpha")
  const range = extractSectionRange(textA.toString(), '#^b1')!
  const slice = new YTextSlice(textA, range)
  assert.equal(slice.read(), 'Alpha')

  // Meanwhile Peer B inserts text ABOVE ^b1 (shifting offsets) and edits # Two below
  textB.insert(17, 'Preamble line\n')
  textB.insert(textB.length, ' Gamma')
  sync()

  // RelativePosition keeps the slice pointed right at "Alpha"
  assert.equal(slice.read(), 'Alpha')

  // Peer A edits "Alpha" -> "Alpha edited" (including at the very end)
  assert.equal(slice.write('Alpha edited'), true)
  sync()

  // ^b1 and surrounding sections are completely intact on both peers
  assert.equal(textB.toString(), '---\ntitle: T\n---\nPreamble line\n# One\nAlpha edited ^b1\n\n# Two\nBeta Gamma')
  assert.equal(slice.read(), 'Alpha edited')

  // Peer B edits both the last word and first word inside the slice concurrently
  const pos = textB.toString().indexOf('edited')
  textB.delete(pos, 6)
  textB.insert(pos, 'updated')
  sync()
  assert.equal(slice.read(), 'Alpha updated')

  const firstPos = textB.toString().indexOf('Alpha')
  textB.delete(firstPos, 5)
  textB.insert(firstPos, 'Omega')
  sync()
  assert.equal(slice.read(), 'Omega updated')
})
