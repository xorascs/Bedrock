import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

declare global {
  interface Env {
    /** A secret (`wrangler secret put GOOGLE_CLIENT_ID`), so `wrangler types` doesn't list it. */
    GOOGLE_CLIENT_ID?: string
  }
}

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined
let googleKeys: ReturnType<typeof createRemoteJWKSet> | undefined

export type Who = { name: string; readOnly: boolean; isAdmin?: boolean }
export type DynamicUser = { name: string; readOnly: boolean; vaults: string[] }
export type AdminUser = DynamicUser & { email: string; source: 'secret' | 'panel' }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const VAULT_RE = /^[\w-]{1,64}$/

/** Lowercase admin emails from the ADMIN_EMAILS secret/var (comma-separated). */
export function adminEmails(env: Env): Set<string> {
  const raw = (env as { ADMIN_EMAILS?: string }).ADMIN_EMAILS ?? ''
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => EMAIL_RE.test(s)))
}

/** Static Google users configured via GOOGLE_* secrets and ADMIN_EMAILS (read-only in the admin panel). */
export function staticGoogleUsers(env: Env): AdminUser[] {
  const out: AdminUser[] = []
  const seen = new Set<string>()
  for (const [name, value] of Object.entries(env as unknown as Record<string, unknown>)) {
    if (!name.startsWith('GOOGLE_') || name === 'GOOGLE_CLIENT_ID' || typeof value !== 'string') continue
    const at = value.indexOf('@')
    const k = parseKey(at < 0 ? value : value.slice(0, at) + '%' + value.slice(at + 1))
    const email = k.hash.replace('%', '@')
    seen.add(email)
    out.push({ email, name: name.slice(7), readOnly: k.readOnly, vaults: k.vaults ?? [], source: 'secret' })
  }
  for (const email of adminEmails(env)) {
    if (seen.has(email)) continue
    out.push({ email, name: email.split('@')[0], readOnly: false, vaults: [], source: 'secret' })
  }
  return out
}

/** Validates a user payload submitted to POST /admin/users. */
export function validateAdminUser(body: unknown): { ok: true; user: DynamicUser & { email: string } } | { ok: false; error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : ''
  if (!EMAIL_RE.test(email) || email.length > 200) return { ok: false, error: 'Некорректный email' }
  const rawName = typeof b?.name === 'string' ? b.name.trim() : ''
  const name = (rawName || email.split('@')[0]).replace(/[\r\n\t]/g, '').slice(0, 40)
  if (!name) return { ok: false, error: 'Укажите имя пользователя' }
  const rawVaults = Array.isArray(b?.vaults) ? b.vaults : typeof b?.vaults === 'string' ? b.vaults.split(',') : []
  const vaults = rawVaults.map((v) => String(v).trim()).filter(Boolean)
  if (vaults.some((v) => !VAULT_RE.test(v))) return { ok: false, error: 'Некорректное имя хранилища (только латиница, цифры, _ и -)' }
  return { ok: true, user: { email, name, readOnly: !!b?.readOnly, vaults } }
}

/**
 * Returns who is connecting, or null when the request must be refused. Checked in this order:
 * 1. Cloudflare Access, when ACCESS_TEAM_DOMAIN and ACCESS_AUD are set (people only, not API tokens);
 * 2. Google sign-in, when GOOGLE_CLIENT_ID is set (one client id or several, comma-separated): "Authorization: Bearer <Google ID token>" whose verified email is
 *    allowed by a secret GOOGLE_<name> = "[ro:]<email>[@main,docs]" (see scripts/users.mjs);
 * 3. keys: "Authorization: Bearer <key>" whose SHA-256 is stored in a secret <prefix><name> (see scripts/users.mjs);
 *    a stored value "ro:<sha256>" makes the key read-only, and "<sha256>@main,docs" allows only those vaults
 *    (no list: every vault on this server);
 * 4. local `wrangler dev` (DEV=1 in .dev.vars): the ?user= parameter (and ?ro=1).
 * A deployed Worker with none of these refuses everyone.
 */
export async function authenticate(
  req: Request,
  env: Env,
  prefix: 'USER_' | 'TOKEN_' = 'USER_',
  vault?: string,
  lookup?: (email: string) => Promise<DynamicUser | null>,
): Promise<Who | null> {
  if (prefix === 'USER_' && env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const token = req.headers.get('Cf-Access-Jwt-Assertion')
    if (!token) return null
    const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`
    jwks ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD })
      return typeof payload.email === 'string' ? { name: payload.email, readOnly: false } : null
    } catch {
      return null
    }
  }

  const bearer = /^Bearer (\S+)$/.exec(req.headers.get('Authorization') ?? '')?.[1]
  if (prefix === 'USER_' && env.GOOGLE_CLIENT_ID && bearer?.split('.').length === 3) {
    googleKeys ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
    return googleUser(bearer, env, vault, googleKeys, lookup)
  }

  const keys = Object.entries(env as unknown as Record<string, unknown>).filter(
    (e): e is [string, string] => e[0].startsWith(prefix) && typeof e[1] === 'string',
  )
  const key = /^Bearer ([\w-]{20,200})$/.exec(req.headers.get('Authorization') ?? '')?.[1]
  if (keys.length) {
    if (!key) return null
    const hash = await sha256(key)
    let found: Who | null = null
    for (const [name, value] of keys) {
      const k = parseKey(value)
      if (sameText(hash, k.hash) && (!k.vaults || (vault !== undefined && k.vaults.includes(vault)))) found = { name: name.slice(prefix.length), readOnly: k.readOnly } // check all: no timing hint
    }
    return found
  }

  if ((env as { DEV?: string }).DEV === '1') {
    const params = new URL(req.url).searchParams
    return {
      name: params.get('user')?.slice(0, 64) || 'dev',
      readOnly: params.get('ro') === '1',
      ...(params.get('admin') === '1' ? { isAdmin: true } : {}),
    }
  }
  return null
}

/** Who a Google ID token belongs to, if its verified email is allowed by GOOGLE_* secrets, ADMIN_EMAILS, or the dynamic list. */
export async function googleUser(
  token: string,
  env: Env,
  vault: string | undefined,
  keys: JWTVerifyGetKey,
  lookup?: (email: string) => Promise<DynamicUser | null>,
): Promise<Who | null> {
  let email: string
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: googleAudiences(env),
    })
    if (payload.email_verified !== true || typeof payload.email !== 'string') return null
    email = payload.email.toLowerCase()
  } catch {
    return null
  }
  const isAdmin = adminEmails(env).has(email)
  for (const [name, value] of Object.entries(env as unknown as Record<string, unknown>)) {
    if (!name.startsWith('GOOGLE_') || name === 'GOOGLE_CLIENT_ID' || typeof value !== 'string') continue
    const at = value.indexOf('@')
    const k = parseKey(at < 0 ? value : value.slice(0, at) + '%' + value.slice(at + 1)) // the email's own @ is not the vault list
    if (k.hash.replace('%', '@') === email && (!k.vaults || (vault !== undefined && k.vaults.includes(vault)))) {
      return { name: name.slice(7), readOnly: k.readOnly, ...(isAdmin ? { isAdmin: true } : {}) }
    }
  }
  if (isAdmin) return { name: email.split('@')[0], readOnly: false, isAdmin: true }
  const dyn = lookup ? await lookup(email) : null
  if (dyn && (!dyn.vaults.length || (vault !== undefined && dyn.vaults.includes(vault)))) return { name: dyn.name, readOnly: dyn.readOnly }
  return null
}

/** GOOGLE_CLIENT_ID may list several OAuth clients, comma-separated: the desktop app's and the Android app's (its "web" client). */
export const googleAudiences = (env: Env) => String(env.GOOGLE_CLIENT_ID ?? '').split(',').map((s) => s.trim()).filter(Boolean)

/** A stored key: "[ro:]<sha256>[@vault1,vault2]". */
export function parseKey(value: string): { hash: string; readOnly: boolean; vaults: string[] | null } {
  let v = value.trim()
  const readOnly = v.toLowerCase().startsWith('ro:')
  if (readOnly) v = v.slice(3)
  const at = v.indexOf('@')
  const vaults = at < 0 ? null : v.slice(at + 1).split(',').map((s) => s.trim()).filter(Boolean)
  return { hash: (at < 0 ? v : v.slice(0, at)).toLowerCase(), readOnly, vaults }
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
