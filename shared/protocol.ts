// Wire format between the app and the vault Durable Object. One WebSocket carries every document of a vault.
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'

/** Id of the document that holds the file list: Y.Map 'files', file id -> { path }. */
export const META = 'meta'
export const DOC_ID = /^[\w-]{1,64}$/

export const MSG = { SYNC: 0, AWARENESS: 1, HELLO: 2 } as const
/** Same numbering as y-protocols/sync. */
export const SYNC = { STEP1: 0, STEP2: 1, UPDATE: 2 } as const

export type Message =
  | { type: typeof MSG.SYNC; docId: string; sync: number; payload: Uint8Array }
  | { type: typeof MSG.AWARENESS; payload: Uint8Array }
  | { type: typeof MSG.HELLO; user: string; readOnly: boolean }

export function encodeSync(docId: string, sync: number, payload: Uint8Array): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, MSG.SYNC)
  encoding.writeVarString(e, docId)
  encoding.writeVarUint(e, sync)
  encoding.writeVarUint8Array(e, payload)
  return encoding.toUint8Array(e)
}

export function encodeAwareness(update: Uint8Array): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, MSG.AWARENESS)
  encoding.writeVarUint8Array(e, update)
  return encoding.toUint8Array(e)
}

export function encodeHello(user: string, readOnly = false): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, MSG.HELLO)
  encoding.writeVarString(e, user)
  encoding.writeVarUint(e, readOnly ? 1 : 0) // appended field: older clients stop reading after the name
  return encoding.toUint8Array(e)
}

/** Throws on malformed input. */
export function decodeMessage(data: Uint8Array): Message {
  const d = decoding.createDecoder(data)
  const type = decoding.readVarUint(d)
  if (type === MSG.SYNC) {
    const docId = decoding.readVarString(d)
    const sync = decoding.readVarUint(d)
    if (!DOC_ID.test(docId) || sync > SYNC.UPDATE) throw new Error('bad sync message')
    return { type: MSG.SYNC, docId, sync, payload: decoding.readVarUint8Array(d) }
  }
  if (type === MSG.AWARENESS) return { type: MSG.AWARENESS, payload: decoding.readVarUint8Array(d) }
  if (type === MSG.HELLO) {
    const user = decoding.readVarString(d)
    return { type: MSG.HELLO, user, readOnly: decoding.hasContent(d) && decoding.readVarUint(d) === 1 }
  }
  throw new Error(`unknown message type ${type}`)
}

/** Yjs encodes an update with no changes as exactly [0, 0]. */
export const isEmptyUpdate = (update: Uint8Array) => update.length === 2 && update[0] === 0 && update[1] === 0

/** Turns a client's last awareness update into one that removes it (same clock + null state is accepted by y-protocols). */
export function awarenessRemoval(update: Uint8Array): Uint8Array {
  const d = decoding.createDecoder(update)
  const e = encoding.createEncoder()
  const count = decoding.readVarUint(d)
  encoding.writeVarUint(e, count)
  for (let i = 0; i < count; i++) {
    encoding.writeVarUint(e, decoding.readVarUint(d)) // client id
    encoding.writeVarUint(e, decoding.readVarUint(d)) // clock
    decoding.readVarString(d) // state
    encoding.writeVarString(e, 'null')
  }
  return encoding.toUint8Array(e)
}
