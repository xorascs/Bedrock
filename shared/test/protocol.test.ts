import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as encoding from 'lib0/encoding'
import { decodeMessage, encodeHello, MSG } from '../protocol.ts'

test('hello carries the role, and the old format still reads as a writer', () => {
  assert.deepEqual(decodeMessage(encodeHello('bob', true)), { type: MSG.HELLO, user: 'bob', readOnly: true })
  assert.deepEqual(decodeMessage(encodeHello('ann')), { type: MSG.HELLO, user: 'ann', readOnly: false })
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, MSG.HELLO)
  encoding.writeVarString(e, 'old')
  assert.deepEqual(decodeMessage(encoding.toUint8Array(e)), { type: MSG.HELLO, user: 'old', readOnly: false })
})
