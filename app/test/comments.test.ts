import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { addThread, anchor, rangeOf, removeReply, removeThread, reply, setResolved, threads, threadsByIds } from '../src/renderer/src/comments.ts'
import { knownPeople, mentionItems, mentions, mentionsIn, mentionText, touchPerson, typedMention } from '../src/renderer/src/mentions.ts'

const note = (text: string) => {
  const doc = new Y.Doc()
  doc.getText('text').insert(0, text)
  return doc
}

test('a comment follows its text through edits, and merges between people', () => {
  const a = note('Hello brave new world')
  const id = addThread(a, anchor(a, 6, 11), { author: 'Алиса', color: 'red' }, 'Точно brave?', 1)
  a.getText('text').insert(0, '>> ') // text before the comment moves it
  assert.deepEqual(threads(a)[0].range, { from: 9, to: 14 })
  assert.equal(a.getText('text').toString().slice(9, 14), 'brave')

  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  reply(a, id, 'Алиса', 'да', 2)
  reply(b, id, 'Боб', 'нет', 3) // concurrent replies both survive
  setResolved(b, id, true)
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const t = threads(a)[0]
  assert.equal(t.replies.length, 2)
  assert.equal(t.resolved, true)
  assert.deepEqual(threads(b)[0].replies.map((r) => r.text).sort(), ['да', 'нет'])

  assert.equal(removeReply(a, id, t.replies.find((r) => r.author === 'Боб')!, 'Алиса'), false) // not her reply
  assert.equal(removeThread(a, id, 'Боб'), false) // not his thread
  a.getText('text').delete(9, 5) // the commented text is gone
  assert.equal(rangeOf(a, t), null)
  assert.equal(removeThread(a, id, 'Алиса'), true)
  assert.equal(threads(a).length, 0)
})

test('threadsByIds returns only unresolved matching threads in order', () => {
  const doc = note('Hello brave new world')
  const a = addThread(doc, anchor(doc, 6, 11), { author: 'Алиса', color: 'red' }, 'first', 1)
  const b = addThread(doc, anchor(doc, 6, 15), { author: 'Боб', color: 'blue' }, 'overlap', 2)
  const c = addThread(doc, anchor(doc, 0, 5), { author: 'Вера', color: 'green' }, 'done', 3)
  setResolved(doc, c, true)
  const all = threads(doc)
  assert.deepEqual(threadsByIds(all, [b, a]).map((t) => t.id), [a, b])
  assert.deepEqual(threadsByIds(all, [c, 'missing']), [])
})

test('mentions: names, names with spaces, not e-mails; who to suggest; where I am mentioned', () => {
  assert.deepEqual(mentionsIn('cc @Иван and @[Анна Петрова], mail a@b.com').map((m) => m.name), ['Иван', 'Анна Петрова'])
  assert.equal(mentionText('Анна Петрова'), '@[Анна Петрова]')
  assert.equal(mentions('спросить @иван', 'Иван'), true)
  assert.deepEqual(typedMention('текст @Ив'), { from: 6, query: 'Ив' })
  assert.deepEqual(typedMention('@[Анна П'), { from: 0, query: 'Анна П' })
  assert.equal(typedMention('a@b'), null)

  const meta = new Y.Doc()
  touchPerson(meta, 'Иван', 'blue')
  touchPerson(meta, 'Я', 'red')
  const doc = note('Привет @Я, посмотри')
  addThread(doc, anchor(doc, 0, 6), { author: 'Боб', color: 'green' }, '@[Я] глянь', 5)
  assert.deepEqual(knownPeople(meta, [{ name: 'Аня', color: 'x' }], [doc], 'Я').map((p) => p.name), ['Аня', 'Боб', 'Иван'])
  const items = mentionItems('n1', doc, 'Я', 9)
  assert.deepEqual(items.map((i) => [i.inComment, i.snippet]), [[false, 'Привет @Я, посмотри'], [true, '@[Я] глянь']])
})
