import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blobHashFromKey, blobKey, deadBlobHashes, historyKey, mergeHistory } from '../src/blobs.ts'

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

test('R2 keys and history merge keep vault isolation, newest-first order, and keep cap', () => {
  const h = 'a'.repeat(64)
  assert.equal(blobKey('main', h), `main/blobs/${h}`)
  assert.equal(blobHashFromKey('main', `main/blobs/${h}`), h)
  assert.equal(blobHashFromKey('main', `other/blobs/${h}`), null)
  assert.equal(blobHashFromKey('main', 'main/blobs/not-a-sha'), null)
  assert.equal(historyKey('main', 'doc-1'), 'main/history/doc-1.json')

  const e = (seq: number, after: string) => ({ seq, author: 'ann', started: seq * 10, ended: seq * 10, before: '', after })
  const merged = mergeHistory([e(1, 'v1'), e(2, 'v2-old')], e(2, 'v2-new'), 2)
  assert.deepEqual(merged.map((x) => [x.seq, x.after]), [[2, 'v2-new'], [1, 'v1']])
  const capped = mergeHistory(merged, e(3, 'v3'), 2)
  assert.deepEqual(capped.map((x) => x.seq), [3, 2])
})
