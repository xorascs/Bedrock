// The public site's password as the vault stores it: PBKDF2-SHA-256 with a random salt, so that the members who can
// read the vault's settings can't look up a weak password in a precomputed table. Format: "pbkdf2$<iterations>$<salt>$<hash>".
// Plain SHA-256 hex (sites set up before this) is still accepted.

export const PBKDF2_ITERATIONS = 100_000
const hex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
const fromHex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)))

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as Uint8Array<ArrayBuffer>, iterations }, key, 256))
}

export async function hashSitePassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${iterations}$${hex(salt)}$${await derive(password, salt, iterations)}`
}

/** Whether `password` matches the stored value (constant time in the hash comparison). */
export async function checkSitePassword(password: string, stored: string): Promise<boolean> {
  const p = stored.trim().split('$')
  let expected: string
  let actual: string
  if (p[0] === 'pbkdf2' && p.length === 4) {
    const iterations = Number(p[1])
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1_000_000) return false
    expected = p[3].toLowerCase()
    actual = await derive(password, fromHex(p[2]), iterations)
  } else {
    expected = stored.trim().toLowerCase()
    actual = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password)))
  }
  if (expected.length !== actual.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}
