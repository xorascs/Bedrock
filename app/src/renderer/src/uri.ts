// bedrock:// links (like obsidian://) and the window's mode from its URL hash. Pure (tested).

/** Where `open` / `new` show the note: this tab, a new tab, a split or a separate window (Obsidian's paneType). */
export type PaneType = 'tab' | 'split' | 'window'
/** x-callback-url: addresses to call back when the action succeeds or fails. */
type Callback = { xSuccess?: string; xError?: string }

export type UriAction = (
  | { action: 'open'; vault?: string; file: string; heading?: string; paneType?: PaneType }
  | { action: 'new'; vault?: string; name?: string; content?: string; folder?: string; paneType?: PaneType; silent?: boolean; append?: boolean; overwrite?: boolean }
  | { action: 'daily'; vault?: string }
  | { action: 'unique'; vault?: string }
  | { action: 'search'; vault?: string; query: string }
  | { action: 'choose-vault' }
) &
  Callback

/** Parses bedrock://open?vault=main&file=Folder%2FNote&heading=…, new, daily, unique, search, choose-vault; null when unknown or malformed. */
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
  const flag = (key: string) => (params.has(key) && params.get(key) !== 'false' ? true : undefined)
  const vault = get('vault')
  const pane = get('paneType')
  const paneType: PaneType | undefined = pane === 'tab' || pane === 'split' || pane === 'window' ? pane : undefined
  // only defined keys, so actions compare cleanly
  const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
  const callback = defined({ xSuccess: get('x-success'), xError: get('x-error') })
  switch (m[1].toLowerCase()) {
    case 'open': {
      const raw = get('file') ?? get('path')
      if (!raw) return null
      const hash = raw.indexOf('#')
      const file = hash >= 0 ? raw.slice(0, hash) : raw
      const heading = get('heading') ?? (hash >= 0 ? raw.slice(hash + 1) : undefined)
      return file ? { action: 'open', vault, file, ...defined({ heading, paneType }), ...callback } : null
    }
    case 'new':
      return { action: 'new', vault, name: get('name') ?? get('file'), content: get('content'), folder: get('folder'), ...defined({ paneType, silent: flag('silent'), append: flag('append'), overwrite: flag('overwrite') }), ...callback }
    case 'daily':
      return { action: 'daily', vault, ...callback }
    case 'unique':
      return { action: 'unique', vault, ...callback }
    case 'search': {
      const query = params.get('query') ?? ''
      return { action: 'search', vault, query, ...callback }
    }
    case 'choose-vault':
      return { action: 'choose-vault', ...callback }
    default:
      return null
  }
}

/** Does this link change the vault (and so need the person's OK when another program sends it)? */
export const writesVault = (a: UriAction) => a.action === 'new' && (a.content !== undefined || !!a.append || !!a.overwrite)

/** The x-success / x-error address with the result's parameters added (x-callback-url). */
export function callbackUrl(base: string, result: Record<string, string>): string | null {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(base) || /^(file|javascript|data|vbscript):/i.test(base)) return null
  const extra = new URLSearchParams(result).toString()
  return extra ? `${base}${base.includes('?') ? '&' : '?'}${extra}` : base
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
