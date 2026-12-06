// WebSocket tickets: browsers and Android WebView can't put "Authorization" on a WebSocket, so the app first gets a
// short-lived ticket over HTTP (where the header works) and opens the socket with ?ticket=. Pure (tested).
import { sameText } from './auth.ts'

/** Who the ticket lets in, for which vault, until when (ms), and a random id that makes it single-use. */
export type TicketData = { vault: string; user: string; ro: boolean; exp: number; id: string }

export const TICKET_TTL_MS = 60_000

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function sign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))))
}

/** "<payload>.<signature>", both base64url: safe in a URL query. */
export async function makeTicket(secret: string, who: { vault: string; user: string; ro: boolean }, now = Date.now()): Promise<{ ticket: string; expires: number }> {
  const data: TicketData = { ...who, exp: now + TICKET_TTL_MS, id: b64url(crypto.getRandomValues(new Uint8Array(12))) }
  const payload = b64url(new TextEncoder().encode(JSON.stringify(data)))
  return { ticket: `${payload}.${await sign(secret, payload)}`, expires: data.exp }
}

/** The ticket's data when its signature is ours, it is for `vault` and not expired; else null. Single use is the caller's. */
export async function readTicket(secret: string, ticket: string, vault: string, now = Date.now()): Promise<TicketData | null> {
  const m = /^([\w-]{1,1000})\.([\w-]{43})$/.exec(ticket)
  if (!m) return null
  if (!sameText(await sign(secret, m[1]), m[2])) return null
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(m[1]))) as TicketData
    if (data.vault !== vault || typeof data.exp !== 'number' || data.exp < now || typeof data.user !== 'string' || typeof data.id !== 'string') return null
    return { vault: data.vault, user: data.user, ro: data.ro === true, exp: data.exp, id: data.id }
  } catch {
    return null
  }
}
