import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkSitePassword, hashSitePassword } from '../sitePassword.ts'

test('site password: salted PBKDF2, and the old plain SHA-256 still accepted', async () => {
  const a = await hashSitePassword('секрет', 1000)
  const b = await hashSitePassword('секрет', 1000)
  assert.match(a, /^pbkdf2\$1000\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
  assert.notEqual(a, b) // a new salt each time
  assert.equal(await checkSitePassword('секрет', a), true)
  assert.equal(await checkSitePassword('Секрет', a), false)
  assert.equal(await checkSitePassword('секрет', 'pbkdf2$0$00$00'), false) // broken value never matches
  const legacy = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('old')))].map((x) => x.toString(16).padStart(2, '0')).join('')
  assert.equal(await checkSitePassword('old', legacy), true)
  assert.equal(await checkSitePassword('new', legacy), false)
})
