import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fillTemplate, formatDate } from '../src/renderer/src/templates.ts'

const d = new Date(2026, 11, 5, 9, 7, 3) // 5 Dec 2026, Saturday, 09:07:03

test('moment-style tokens, in Russian', () => {
  assert.equal(formatDate(d, 'YYYY-MM-DD'), '2026-12-05')
  assert.equal(formatDate(d, 'YYYYMMDDHHmm'), '202612050907')
  assert.equal(formatDate(d, 'D MMMM YYYY'), '5 декабря 2026')
  assert.equal(formatDate(d, 'dddd'), 'суббота')
  assert.equal(formatDate(d, 'HH:mm:ss'), '09:07:03')
  assert.equal(formatDate(d, 'h:mm A'), '9:07 AM')
  assert.equal(formatDate(d, 'YYYY/MM/[Неделя] DD'), '2026/12/Неделя 05')
})

test('template variables', () => {
  const settings = { dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' }
  assert.equal(
    fillTemplate('# {{title}}\nСоздано {{date}} в {{time}}, {{date:D MMMM}} {{ Title }}', 'Встреча', settings, d),
    '# Встреча\nСоздано 2026-12-05 в 09:07, 5 декабря Встреча',
  )
})

test('a template merges its properties into the note', async () => {
  const { applyTemplateProperties } = await import('../src/renderer/src/properties.ts')
  const note = '---\ntags:\n  - work\nstatus: draft\n---\nBody'
  const template = '---\ntags: [meeting]\nstatus: new\ntype: meeting\n---\n## Agenda\n'
  const { noteText, body } = applyTemplateProperties(note, template)
  assert.equal(body, '## Agenda\n')
  assert.match(noteText, /tags:\n {2}- work\n {2}- meeting/)
  assert.match(noteText, /status: draft/) // kept
  assert.match(noteText, /type: meeting/) // added
  assert.ok(noteText.endsWith('---\nBody'))
  assert.equal(applyTemplateProperties('plain', '---\na: 1\n---\nx').noteText, '---\na: 1\n---\nplain')
})

test('daily note names read back as days', async () => {
  const { parseDateName } = await import('../src/renderer/src/templates.ts')
  assert.deepEqual(parseDateName('2026-12-05', 'YYYY-MM-DD'), new Date(2026, 11, 5))
  assert.deepEqual(parseDateName('Журнал 05.12.26', '[Журнал] DD.MM.YY'), new Date(2026, 11, 5))
  assert.deepEqual(parseDateName('2026/12/5', 'YYYY/MM/D'), new Date(2026, 11, 5))
  assert.equal(parseDateName('2026-13-05', 'YYYY-MM-DD'), null)
  assert.equal(parseDateName('Встреча', 'YYYY-MM-DD'), null)
  assert.equal(parseDateName('5 декабря 2026', 'D MMMM YYYY'), null)
  assert.equal(fillTemplate('{{date:dddd, D MMMM}}', 'x', { dateFormat: '', timeFormat: '' }, new Date(2026, 11, 1)), 'вторник, 1 декабря')
})

test('removing notes: attachments nobody else uses', async () => {
  const { orphanedAttachments } = await import('../src/renderer/src/links.ts')
  const files = [
    { id: 'a', path: 'A.md' }, { id: 'b', path: 'B.md' },
    { id: 'p1', path: 'img/one.png', hash: 'h1' }, { id: 'p2', path: 'img/two.png', hash: 'h2' }, { id: 'p3', path: 'doc.pdf', hash: 'h3' },
  ]
  const removed = [{ path: 'A.md', text: '![[one.png]] ![[two.png]] [x](doc.pdf) [[B]]' }]
  assert.deepEqual(orphanedAttachments(removed, ['see ![[two.png]]'], files), ['p1', 'p3'])
})
