// The sync socket is opened by the window (Chromium: uses the system proxy), "Проверить" by the main process (Node:
// ignores it). A VPN in "system proxy" mode can pass the check and still drop the socket, so the server goes direct.

const SCHEMES: Record<string, string> = { PROXY: 'http', HTTPS: 'https', SOCKS: 'socks4', SOCKS4: 'socks4', SOCKS5: 'socks5' }

/** `session.resolveProxy()`'s PAC answer ("PROXY h:p; DIRECT") as `setProxy` rules; '' when it is direct or unreadable. */
export function pacToRules(pac: string): string {
  const out: string[] = []
  for (const entry of pac.split(';')) {
    const [kind, host] = entry.trim().split(/\s+/)
    if (!kind) continue
    if (kind.toUpperCase() === 'DIRECT') out.push('direct://')
    else if (SCHEMES[kind.toUpperCase()] && host) out.push(`${SCHEMES[kind.toUpperCase()]}://${host}`)
    else return '' // unknown entry: leave the system setting alone
  }
  return out.some((r) => r !== 'direct://') ? out.join(',') : ''
}

/** Failed socket attempts in a row after which the other route (direct ↔ system proxy) is tried. */
export const SWITCH_AFTER = 3
