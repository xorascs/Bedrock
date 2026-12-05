import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { applyTextDiff } from '../diff.ts'
import { awarenessRemoval, decodeMessage, encodeSync, isEmptyUpdate, MSG, SYNC } from '../protocol.ts'

const text = (doc: Y.Doc) => doc.getText('text').toString()

test('a disk edit merges with a concurrent remote edit', () => {
  const a = new Y.Doc()
  const b = new Y.Doc()
  a.getText('text').insert(0, 'alpha beta gamma')
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))

  applyTextDiff(a.getText('text'), 'alpha BETA gamma') // someone saved the file in another editor
  b.getText('text').insert(16, '!') // meanwhile a colleague typed at the end

  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  assert.equal(text(a), 'alpha BETA gamma!')
  assert.equal(text(b), text(a))
})

test('diff handles insert-only, delete-only and full replace', () => {
  for (const [from, to] of [['abc', 'abXc'], ['abXc', 'abc'], ['abc', ''], ['', 'new'], ['aaa', 'aaaa']]) {
    const doc = new Y.Doc()
    doc.getText('text').insert(0, from)
    applyTextDiff(doc.getText('text'), to)
    assert.equal(text(doc), to)
  }
})

test('an up-to-date peer produces an empty update', () => {
  const doc = new Y.Doc()
  doc.getText('text').insert(0, 'x')
  assert.ok(isEmptyUpdate(Y.encodeStateAsUpdate(new Y.Doc())))
  assert.deepEqual([...Y.encodeStateVector(new Y.Doc())], [0]) // the server hardcodes this
  assert.ok(isEmptyUpdate(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc))))
  assert.ok(isEmptyUpdate(Y.diffUpdate(Y.encodeStateAsUpdate(doc), Y.encodeStateVector(doc))))
  assert.ok(!isEmptyUpdate(Y.encodeStateAsUpdate(doc)))
})

test('messages round-trip and junk is rejected', () => {
  const msg = decodeMessage(encodeSync('n-1', SYNC.UPDATE, new Uint8Array([1, 2, 3])))
  assert.equal(msg.type, MSG.SYNC)
  assert.deepEqual(msg.type === MSG.SYNC && [msg.docId, msg.sync, [...msg.payload]], ['n-1', SYNC.UPDATE, [1, 2, 3]])
  assert.throws(() => decodeMessage(encodeSync('../x', SYNC.UPDATE, new Uint8Array())))
  assert.throws(() => decodeMessage(new Uint8Array([9])))
})

test('awareness removal hides a peer', async () => {
  const { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } = await import('y-protocols/awareness')
  const alice = new Awareness(new Y.Doc())
  const bob = new Awareness(new Y.Doc())
  alice.setLocalStateField('user', { name: 'alice' })
  const update = encodeAwarenessUpdate(alice, [alice.clientID])
  applyAwarenessUpdate(bob, update, 'remote')
  assert.equal(bob.getStates().get(alice.clientID)?.user.name, 'alice')
  applyAwarenessUpdate(bob, awarenessRemoval(update), 'remote')
  assert.equal(bob.getStates().has(alice.clientID), false)
  alice.destroy()
  bob.destroy()
})
