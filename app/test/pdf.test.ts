import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { deletePdfAnnotation, parsePdfAnnotations, pdfSidecarPath, upsertPdfAnnotation } from '../src/renderer/src/pdfAnnotations.ts'
import { buildPdfSearchDoc, cachePdfPages, getIndexedPdf, pdfPageForLine } from '../src/renderer/src/pdfIndex.ts'
import { rewritePdfAnchors } from '../src/renderer/src/pdfOptions.ts'

const require = createRequire(import.meta.url)
const domino = require('@mixmark-io/domino') as { createDocument: (html?: string) => Document }

test('pdfAnnotations: upsert, parse, edit, and delete preserve user prose and frontmatter', () => {
  const pdf = 'docs/guide.pdf'
  assert.equal(pdfSidecarPath(pdf), 'docs/guide.pdf.md')

  let md = upsertPdfAnnotation('', pdf, {
    id: 'a1',
    page: 2,
    color: 'yellow',
    selection: [1, 0, 3, 5],
    quote: 'Important theorem\nsecond line',
    note: 'Check proof later',
  })
  assert.match(md, /^---\npdf: "docs\/guide\.pdf"\n---/)
  assert.match(md, /— \[\[docs\/guide\.pdf#page=2&selection=1,0,3,5\]\]/)

  // User adds custom prose around annotations
  md += '\nMy custom summary paragraph.\n'
  md = upsertPdfAnnotation(md, pdf, {
    id: 'a2',
    page: 5,
    color: 'blue',
    quote: 'Another quote',
    note: '',
  })

  const parsed = parsePdfAnnotations(md)
  assert.equal(parsed.length, 2)
  assert.deepEqual(parsed[0], {
    id: 'a1',
    page: 2,
    color: 'yellow',
    selection: [1, 0, 3, 5],
    quote: 'Important theorem\nsecond line',
    note: 'Check proof later',
  })
  assert.equal(parsed[1].id, 'a2')
  assert.equal(parsed[1].color, 'blue')
  assert.equal(parsed[1].note, '')

  // Update color & note of a1 in place
  md = upsertPdfAnnotation(md, pdf, { ...parsed[0], color: 'green', note: 'Verified!' })
  const updated = parsePdfAnnotations(md)
  assert.equal(updated.length, 2)
  assert.equal(updated[0].color, 'green')
  assert.equal(updated[0].note, 'Verified!')
  assert.ok(md.includes('My custom summary paragraph.'))

  // Delete a1 keeps a2 and custom prose
  md = deletePdfAnnotation(md, 'a1')
  const remaining = parsePdfAnnotations(md)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].id, 'a2')
  assert.ok(md.includes('My custom summary paragraph.'))
})

test('pdfIndex: buildPdfSearchDoc wraps long pages and maps line indices back to 1-based pages', () => {
  const longPara = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ')
  const doc = buildPdfSearchDoc(['First page intro\nSecond line', longPara, 'Third page needle'])
  const lines = doc.text.split('\n')
  assert.equal(lines.length, doc.linePages.length)
  assert.equal(doc.linePages[0], 1)
  assert.equal(doc.linePages[1], 1)
  const lastIdx = lines.findIndex((l) => l.includes('Third page needle'))
  assert.ok(lastIdx > 2)
  assert.equal(doc.linePages[lastIdx], 3)

  cachePdfPages('h123', ['Alpha page', 'Beta needle'])
  assert.ok(getIndexedPdf('h123')?.text.includes('Beta needle'))
  assert.equal(pdfPageForLine('h123', 0), 1)
  assert.equal(pdfPageForLine('h123', 1), 2)
})

test('rewritePdfAnchors: wires headings, hierarchical subpaths, block IDs, and keeps footnotes intact', () => {
  const document = domino.createDocument(`
    <div id="root">
      <h1>Введение</h1>
      <p>
        <a class="internal-link" data-target="#Введение">Intro</a>
        <a class="internal-link" data-target="Notes/Spec#Часть 2#Детали">Nested</a>
        <a class="internal-link" data-target="#^key-block">Block</a>
        <a class="internal-link" data-target="OtherNote#Введение">Other</a>
        <a href="#Часть 2">MdLink</a>
        <a href="#fn1" id="fnref1">1</a>
      </p>
      <h1>Часть 1</h1>
      <h2>Детали</h2>
      <h1>Часть 2</h1>
      <h2>Детали</h2>
      <p>Important paragraph ^key-block</p>
      <section class="footnotes"><ol><li id="fn1">Footnote <a href="#fnref1">↩</a></li></ol></section>
    </div>
  `)
  const root = document.getElementById('root')!
  rewritePdfAnchors(root, 'Notes/Spec.md')

  const links = Array.from(root.querySelectorAll('a'))
  const h1Intro = root.querySelectorAll('h1')[0]
  const h1Part2 = root.querySelectorAll('h1')[2]
  const h2Details2 = root.querySelectorAll('h2')[1]
  const blockP = Array.from(root.querySelectorAll('p'))[1]

  assert.ok(h1Intro.id, 'Heading must receive id')
  assert.equal(links[0].getAttribute('href'), `#${h1Intro.id}`)
  assert.equal(links[1].getAttribute('href'), `#${h2Details2.id}`, 'Hierarchical H1#H2 must resolve to the second Детали')
  assert.equal(links[2].getAttribute('href'), `#${blockP.id}`, 'Block link #^key-block must resolve to paragraph anchor')
  assert.equal(blockP.textContent?.trim(), 'Important paragraph', 'Visible ^key-block suffix must be stripped')
  assert.equal(links[3].getAttribute('href'), null, 'Cross-note link must stay without broken href')
  assert.equal(links[4].getAttribute('href'), `#${h1Part2.id}`, 'Markdown #anchor link must resolve to heading id')
  assert.equal(links[5].getAttribute('href'), '#fn1', 'Footnote link must remain intact')
})
