import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deadBlobHashes } from '../src/blobs.ts'

test('blob GC keeps active, trashed, and recently uploaded blobs and drops stale orphans', () => {
  const cutoff = 1000
  const blobs = [
    { hash: 'active', created: 0 },
    { hash: 'trashed', created: 500 },
    { hash: 'fresh-orphan', created: 1001 },
    { hash: 'stale-orphan', created: 1000 },
    { hash: 'legacy-orphan', created: 0 },
  ]
  const refs = [{ hash: 'active' }, { hash: 'trashed' }, {}]
  assert.deepEqual(deadBlobHashes(blobs, refs, cutoff), ['stale-orphan', 'legacy-orphan'])
})
