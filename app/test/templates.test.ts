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
