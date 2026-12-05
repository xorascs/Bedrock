// bedrock:// links (like obsidian://) and the window's mode from its URL hash. Pure (tested).

export type UriAction =
  | { action: 'open'; vault?: string; file: string; heading?: string }
  | { action: 'new'; vault?: string; name?: string; content?: string; folder?: string }
  | { action: 'daily'; vault?: string }
  | { action: 'unique'; vault?: string }
  | { action: 'search'; vault?: string; query: string }

/** Parses bedrock://open?vault=main&file=Folder%2FNote&heading=…, new, daily, unique, search; null when unknown or malformed.
 *  x-success / x-error callbacks are ignored. */
export function parseUri(url: string): UriAction | null {
  const m = /^bedrock:(?:\/\/)?([a-z-]+)\/?(?:\?(.*))?$/i.exec(url.trim())
  if (!m) return null
  let params: URLSearchParams
  try {
    params = new URLSearchParams(m[2] ?? '')
  } catch {
    return null
  }
  const get = (key: string) => params.get(key) || undefined
  const vault = get('vault')
  switch (m[1].toLowerCase()) {
    case 'open': {
      const raw = get('file') ?? get('path')
      if (!raw) return null
      const hash = raw.indexOf('#')
      const file = hash >= 0 ? raw.slice(0, hash) : raw
      const heading = get('heading') ?? (hash >= 0 ? raw.slice(hash + 1) : undefined)
      return file ? { action: 'open', vault, file, ...(heading ? { heading } : {}) } : null
    }
    case 'new':
      return { action: 'new', vault, name: get('name') ?? get('file'), content: get('content'), folder: get('folder') }
    case 'daily':
      return { action: 'daily', vault }
    case 'unique':
      return { action: 'unique', vault }
    case 'search': {
      const query = params.get('query') ?? ''
      return { action: 'search', vault, query }
    }
    default:
      return null
  }
}

export type WindowMode = { kind: 'main' } | { kind: 'popout'; view: unknown } | { kind: 'file'; path: string }

/** What this window shows, from location.hash: '#popout=<view JSON>' or '#file=<absolute path>'. */
export function windowMode(hash: string): WindowMode {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const popout = params.get('popout')
  if (popout) {
    try {
      return { kind: 'popout', view: JSON.parse(popout) }
    } catch {
      return { kind: 'main' }
    }
  }
  const file = params.get('file')
  return file ? { kind: 'file', path: file } : { kind: 'main' }
}
