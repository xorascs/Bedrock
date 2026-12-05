import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { decodeMessage, encodeHello, MSG, SYNC } from '../protocol.ts'
import { SyncClient } from '../sync-client.ts'

test('hello carries the role, and the old format still reads as a writer', () => {
  assert.deepEqual(decodeMessage(encodeHello('bob', true)), { type: MSG.HELLO, user: 'bob', readOnly: true })
  assert.deepEqual(decodeMessage(encodeHello('ann')), { type: MSG.HELLO, user: 'ann', readOnly: false })
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, MSG.HELLO)
  encoding.writeVarString(e, 'old')
  assert.deepEqual(decodeMessage(encoding.toUint8Array(e)), { type: MSG.HELLO, user: 'old', readOnly: false })
})

test('SyncClient.flush sends batched updates immediately', () => {
  const sent: Uint8Array[] = []
  const meta = new Y.Doc()
  const client = new SyncClient('ws://127.0.0.1:9/v/t', meta)
  const note = new Y.Doc()
  client.addDoc('n1', note)
  client.status = 'online'
  ;(client as unknown as { ws: { readyState: number; send: (d: Uint8Array) => void; close: () => void } }).ws = {
    readyState: WebSocket.OPEN,
    send: (d) => sent.push(d),
    close: () => {},
  }
  note.getText('text').insert(0, 'fast edit')
  assert.equal(sent.length, 0) // still inside the 300 ms batch window
  client.flush()
  assert.equal(sent.length, 1)
  const msg = decodeMessage(sent[0])
  assert.equal(msg.type, MSG.SYNC)
  assert.equal(msg.docId, 'n1')
  assert.equal(msg.sync, SYNC.UPDATE)
  client.stop()
})
