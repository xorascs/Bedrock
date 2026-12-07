import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkMention, mentionLines } from '../src/renderer/src/links.ts'
import { type LinkNote, noteBlocks, parseLinkQuery, searchBlocks, searchHeadings, withBlockId } from '../src/renderer/src/linkSuggest.ts'
import { convertValue, inferKind, kindFor } from '../src/renderer/src/propertyTypes.ts'
import { colorHighlights, embedFrameUrl, isOpeningHighlight, isWideMermaid, MERMAID_FONT_SIZE, toggleWideMermaid } from '../src/renderer/src/syntaxExtras.ts'
import * as T from '../src/renderer/src/tables.ts'

test('coloured highlights', () => {
  assert.equal(colorHighlights('<p><mark>🔴 red</mark> <mark>plain</mark></p>'), '<p><mark class="hl-red">red</mark> <mark>plain</mark></p>')
  assert.equal(isOpeningHighlight('text =='), true)
  assert.equal(isOpeningHighlight('==done=='), false) // closing
  assert.equal(isOpeningHighlight('a === b'), false)
})

test('video and tweet embeds', () => {
  assert.equal(embedFrameUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s')?.url, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=65')
  assert.equal(embedFrameUrl('https://youtu.be/dQw4w9WgXcQ')?.url, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
  assert.equal(embedFrameUrl('https://vimeo.com/76979871')?.url, 'https://player.vimeo.com/video/76979871')
  assert.deepEqual(embedFrameUrl('https://x.com/user/status/123456'), { url: 'https://platform.twitter.com/embed/Tweet.html?id=123456', kind: 'tweet' })
  assert.equal(embedFrameUrl('https://example.com/a.png'), null)
  assert.equal(embedFrameUrl('img.png'), null)
})

const TABLE = '| Name | Qty |\n| :--- | --: |\n| b | 10 |\n| a | 9 |'

test('tables: parse and format', () => {
  const t = T.parseTable(TABLE)!
  assert.deepEqual(t.align, ['left', 'right'])
  assert.deepEqual(t.rows, [['Name', 'Qty'], ['b', '10'], ['a', '9']])
  assert.equal(T.formatTable(t), '| Name | Qty |\n| :--- | --: |\n| b    | 10  |\n| a    | 9   |')
  assert.deepEqual(T.splitRow('| a \\| b | c |'), ['a \\| b', 'c'])
  assert.deepEqual(T.splitRow('| $|a| + |b|$ | `x | y` |'), ['$|a| + |b|$', '`x | y`'])
  assert.deepEqual(T.splitRow('| $$P(A|B)$$ | ``a `|` b`` |'), ['$$P(A|B)$$', '``a `|` b``'])
  assert.deepEqual(T.splitRow('| costs $5 | $10 |'), ['costs $5', '$10'])
  assert.deepEqual(T.splitRow('| a \\\\| b |'), ['a \\\\', 'b'])
  assert.equal(T.unescapeTableCell('a \\| b'), 'a | b')
  assert.equal(T.unescapeTableCell('$|a|$'), '$|a|$')
  const mathTable = T.parseTable('| $|a|$ | `x | y` |\n| --- | --- |\n| $|x| + |y|$ | `p | q` |')!
  assert.deepEqual(mathTable.rows, [['$|a|$', '`x | y`'], ['$|x| + |y|$', '`p | q`']])
  assert.equal(T.parseTable('just text\nmore'), null)
})

test('tables: rows, columns, sort, align', () => {
  const t = T.parseTable(TABLE)!
  assert.deepEqual(T.sortRows(t, 1, 'asc').rows.slice(1).map((r) => r[1]), ['9', '10']) // numbers by value
  assert.deepEqual(T.sortRows(t, 0, 'desc').rows.slice(1).map((r) => r[0]), ['b', 'a'])
  assert.deepEqual(T.insertRow(t, 0).rows[1], ['', '']) // never above the header
  assert.equal(T.deleteRow(t, 0), t)
  assert.deepEqual(T.deleteRow(t, 1).rows, [['Name', 'Qty'], ['a', '9']])
  assert.deepEqual(T.moveRow(t, 2, -1).rows.slice(1), [['a', '9'], ['b', '10']])
  assert.equal(T.moveRow(t, 1, -1), t) // the header stays first
  const c = T.insertColumn(t, 1)
  assert.deepEqual(c.rows[0], ['Name', '', 'Qty'])
  assert.deepEqual(c.align, ['left', null, 'right'])
  assert.deepEqual(T.deleteColumn(t, 0).rows[0], ['Qty'])
  assert.deepEqual(T.moveColumn(t, 0, 1).align, ['right', 'left'])
  assert.deepEqual(T.alignColumn(t, 0, 'center').align, ['center', 'right'])
  assert.ok(T.parseTable(T.NEW_TABLE))
})

test('link queries', () => {
  assert.deepEqual(parseLinkQuery('Note'), { kind: 'notes', query: 'Note' })
  assert.deepEqual(parseLinkQuery('Note#Intro'), { kind: 'headings', note: 'Note', query: 'Intro', offset: 5 })
  assert.deepEqual(parseLinkQuery('#'), { kind: 'headings', note: '', query: '', offset: 1 })
  assert.deepEqual(parseLinkQuery('Note#^par'), { kind: 'blocks', note: 'Note', query: 'par', offset: 6 })
  assert.deepEqual(parseLinkQuery('## setup'), { kind: 'vaultHeadings', query: 'setup' })
  assert.deepEqual(parseLinkQuery('^^text'), { kind: 'vaultBlocks', query: 'text' })
})

const NOTE = '---\ntitle: x\n---\n# Heading\nFirst line\nsecond line ^abc\n\n- item one\n- item two\n\n| a |\n| - |\n\n^tbl\n\n```\ncode ^no\n```'

test('blocks of a note', () => {
  const blocks = noteBlocks(NOTE)
  assert.deepEqual(blocks.map((b) => [b.line, b.text, b.id]), [
    [5, 'First line second line', 'abc'],
    [7, 'item one', null],
    [8, 'item two', null],
    [11, '| a | | - |', 'tbl'],
  ])
  assert.equal(withBlockId('- item one', blocks[1], 'x1'), '- item one ^x1')
  assert.equal(withBlockId('> quote', { separate: true }, 'q'), '> quote\n\n^q')
})

test('vault-wide heading and block search', () => {
  const notes: LinkNote[] = [{ id: '1', name: 'A', text: NOTE, aliases: [] }, { id: '2', name: 'B', text: '## Setup guide\ntext', aliases: [] }]
  assert.deepEqual(searchHeadings(notes, 'guide set').map((h) => [h.note.name, h.heading.text]), [['B', 'Setup guide']])
  assert.deepEqual(searchBlocks(notes, 'item two').map((b) => b.block.line), [8])
  assert.deepEqual(searchBlocks(notes, ''), [])
})

test('aliases in unlinked mentions', () => {
  assert.deepEqual(mentionLines('one\nsee the RP here\nRoad plan', ['Roadmap', 'RP', 'Road plan']), [1, 2])
  assert.equal(linkMention('see the RP here', 'Roadmap', ['RP']), 'see the [[Roadmap|RP]] here')
})

test('property types', () => {
  assert.equal(inferKind('tags', 'x'), 'tags')
  assert.equal(inferKind('due', '2024-03-05'), 'date')
  assert.equal(kindFor('due', '2024-03-05', 'text'), 'text')
  assert.equal(kindFor('n', 'abc', 'number'), 'text') // doesn't fit the vault's type: shown as what it is
  assert.equal(kindFor('n', null, 'number'), 'number')
  assert.deepEqual(convertValue('a, b', 'list'), ['a', 'b'])
  assert.deepEqual(convertValue(['#x', 'y'], 'tags'), ['x', 'y'])
  assert.equal(convertValue('12', 'number'), 12)
  assert.equal(convertValue('abc', 'number'), null)
  assert.equal(convertValue('true', 'checkbox'), true)
  assert.equal(convertValue('2024-03-05T10:00', 'date'), '2024-03-05')
  assert.equal(convertValue('2024-03-05', 'datetime'), '2024-03-05T00:00')
  assert.equal(convertValue(['a', 'b'], 'text'), 'a, b')
})

test('table setCell, table task offsets, and PDF hash/quote helpers', async () => {
  const t = T.parseTable(TABLE)!
  assert.equal(T.setCell(t, 1, 0, 'x|y\nz').rows[1][0], 'x\\|y<br>z')
  assert.equal(T.setCell(t, 1, 0, '`a | b` | $|x|$').rows[1][0], '`a | b` \\| $|x|$')
  assert.equal(T.setCell(t, 1, 0, '$|a| + |b|$').rows[1][0], '$|a| + |b|$')

  const row = '  | $|a| + |b|$ | [ ] first<br>[x] second | [ ] | [1] note | `[ ]` |'
  const t0 = T.findTableTaskOffset(row, 1, 0)!
  assert.equal(t0.status, ' ')
  assert.equal(row[t0.offset], ' ')
  const t1 = T.findTableTaskOffset(row, 1, 1)!
  assert.equal(t1.status, 'x')
  assert.equal(row[t1.offset], 'x')
  const tSolo = T.findTableTaskOffset(row, 2, 0)!
  assert.equal(tSolo.status, ' ')
  assert.equal(row[tSolo.offset], ' ')
  assert.equal(T.findTableTaskOffset(row, 3, 0), null) // [1] is not a task checkbox
  assert.equal(T.findTableTaskOffset(row, 4, 0), null) // inline code `[ ]` is not a task checkbox

  const { formatPdfLink, formatPdfQuote, parsePdfHash } = await import('../src/renderer/src/pdfHash.ts')
  assert.deepEqual(parsePdfHash('#page=4&selection=1,2,3,4&height=500'), { page: 4, selection: [1, 2, 3, 4], height: 500 })
  assert.equal(formatPdfLink('Docs/a.pdf', 4, [1, 2, 3, 4]), '[[Docs/a.pdf#page=4&selection=1,2,3,4]]')
  assert.equal(formatPdfQuote('a.pdf', 2, 'line1\nline2'), '> line1\n> line2\n— [[a.pdf#page=2]]')
})

test('mermaid default font size and full-width state', () => {
  assert.equal(MERMAID_FONT_SIZE, '18px')
  const a = 'flowchart LR\n  A --> B'
  const b = 'flowchart TD\n  X --> Y'
  assert.equal(isWideMermaid(a), false)
  assert.equal(toggleWideMermaid(a), true)
  assert.equal(isWideMermaid(`  ${a}\n`), true)
  assert.equal(isWideMermaid(b), false)
  assert.equal(toggleWideMermaid(a), false)
  assert.equal(isWideMermaid(a), false)
})
