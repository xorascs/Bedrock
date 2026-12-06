import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authenticate, sha256 } from '../src/auth.ts'

const req = (headers: Record<string, string> = {}, url = 'https://bedrock.example/v/main') => new Request(url, { headers })
type E = Parameters<typeof authenticate>[1]

test('personal keys: right key names the user, anything else is refused', async () => {
  const env = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', USER_alice: await sha256('a'.repeat(40)), USER_bob: `ro:${await sha256('b'.repeat(40))}` } as unknown as E
  assert.deepEqual(await authenticate(req({ Authorization: `Bearer ${'a'.repeat(40)}` }), env), { name: 'alice', readOnly: false })
  assert.deepEqual(await authenticate(req({ Authorization: `Bearer ${'b'.repeat(40)}` }), env), { name: 'bob', readOnly: true })
  assert.equal(await authenticate(req({ Authorization: `Bearer ${'c'.repeat(40)}` }), env), null)
  assert.equal(await authenticate(req(), env), null)
  assert.equal(await authenticate(req({}, 'https://x/v/main?user=alice'), env), null) // ?user= only in dev
})

test('API tokens are separate from personal keys', async () => {
  const env = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', USER_alice: await sha256('a'.repeat(40)), TOKEN_bot: await sha256('t'.repeat(40)) } as unknown as E
  assert.deepEqual(await authenticate(req({ Authorization: `Bearer ${'t'.repeat(40)}` }), env, 'TOKEN_'), { name: 'bot', readOnly: false })
  assert.equal(await authenticate(req({ Authorization: `Bearer ${'a'.repeat(40)}` }), env, 'TOKEN_'), null)
  assert.equal(await authenticate(req({ Authorization: `Bearer ${'t'.repeat(40)}` }), env), null)
})

test('no users and no DEV: a deployed Worker refuses everyone', async () => {
  const env = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' } as unknown as E
  assert.equal(await authenticate(req({}, 'https://x/v/main?user=alice'), env), null)
})

test('dev mode trusts ?user=', async () => {
  const env = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', DEV: '1' } as unknown as E
  assert.deepEqual(await authenticate(req({}, 'https://x/v/main?user=alice'), env), { name: 'alice', readOnly: false })
  assert.deepEqual(await authenticate(req({}, 'https://x/v/main?user=alice&ro=1'), env), { name: 'alice', readOnly: true })
})

test('a key limited to some vaults opens only those', async () => {
  const env = { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '', USER_carol: `ro:${await sha256('c'.repeat(40))}@main, docs`, USER_dan: `${await sha256('d'.repeat(40))}@docs` } as unknown as E
  const as = (k: string) => req({ Authorization: `Bearer ${k.repeat(40)}` })
  assert.deepEqual(await authenticate(as('c'), env, 'USER_', 'main'), { name: 'carol', readOnly: true })
  assert.deepEqual(await authenticate(as('c'), env, 'USER_', 'docs'), { name: 'carol', readOnly: true })
  assert.equal(await authenticate(as('c'), env, 'USER_', 'secret'), null)
  assert.equal(await authenticate(as('d'), env, 'USER_', 'main'), null)
  assert.deepEqual(await authenticate(as('d'), env, 'USER_', 'docs'), { name: 'dan', readOnly: false })
})

test('Google sign-in: a verified, allowed email names the user', async () => {
  const { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } = await import('jose')
  const { googleUser } = await import('../src/auth.ts')
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'RS256' }] })
  const env = { GOOGLE_CLIENT_ID: 'app.apps.googleusercontent.com', GOOGLE_alice: 'Alice@Gmail.com', GOOGLE_bob: 'ro:bob@x.org@docs' } as unknown as E
  const token = (claims: Record<string, unknown>, aud = 'app.apps.googleusercontent.com') =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer('https://accounts.google.com').setAudience(aud).setExpirationTime('1h').sign(privateKey)
  assert.deepEqual(await googleUser(await token({ email: 'alice@gmail.com', email_verified: true }), env, 'main', keys), { name: 'alice', readOnly: false })
  assert.deepEqual(await googleUser(await token({ email: 'bob@x.org', email_verified: true }), env, 'docs', keys), { name: 'bob', readOnly: true })
  assert.equal(await googleUser(await token({ email: 'bob@x.org', email_verified: true }), env, 'main', keys), null) // not his vault
  assert.equal(await googleUser(await token({ email: 'alice@gmail.com', email_verified: false }), env, 'main', keys), null)
  assert.equal(await googleUser(await token({ email: 'eve@gmail.com', email_verified: true }), env, 'main', keys), null)
  assert.equal(await googleUser(await token({ email: 'alice@gmail.com', email_verified: true }, 'other-app'), env, 'main', keys), null)
})

test('Google admin and dynamic user whitelist: admins get isAdmin, panel users obey vault and readOnly limits', async () => {
  const { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } = await import('jose')
  const { googleUser, validateAdminUser } = await import('../src/auth.ts')
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'RS256' }] })
  const env = { GOOGLE_CLIENT_ID: 'app.apps.googleusercontent.com', ADMIN_EMAILS: 'Owner@Gmail.com' } as unknown as E
  const token = (email: string) =>
    new SignJWT({ email, email_verified: true }).setProtectedHeader({ alg: 'RS256' }).setIssuer('https://accounts.google.com').setAudience('app.apps.googleusercontent.com').setExpirationTime('1h').sign(privateKey)
  const lookup = async (email: string) => (email === 'guest@gmail.com' ? { name: 'guest', readOnly: true, vaults: ['docs'] } : null)
  assert.deepEqual(await googleUser(await token('owner@gmail.com'), env, 'main', keys, lookup), { name: 'owner', readOnly: false, isAdmin: true })
  assert.deepEqual(await googleUser(await token('guest@gmail.com'), env, 'docs', keys, lookup), { name: 'guest', readOnly: true })
  assert.equal(await googleUser(await token('guest@gmail.com'), env, 'main', keys, lookup), null)
  assert.equal(validateAdminUser({ email: 'bad' }).ok, false)
  assert.deepEqual(validateAdminUser({ email: '  Alex@Gmail.com ', name: '', readOnly: true, vaults: 'main, docs' }), {
    ok: true,
    user: { email: 'alex@gmail.com', name: 'alex', readOnly: true, vaults: ['main', 'docs'] },
  })
})
