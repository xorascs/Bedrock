// Which files of the vault's .obsidian/ folder (Obsidian's own settings, kept on this computer) the window may touch.
// Pure (tested): main/index.ts resolves the allowed paths under the vault.

/** Obsidian's settings files Bedrock reads and writes. */
const CONFIG = /^(app|appearance|hotkeys|daily-notes|templates|zk-prefixer|bookmarks|core-plugins|graph|community-plugins)\.json$/
/** One path segment: a file or folder name (no hidden names, separators or Windows-reserved characters). */
const NAME = /^(?!\.)[^/\\:*?"<>|\0]{1,100}$/
const ok = (name: string) => NAME.test(name) && !/^\.+$/.test(name) && name.trim() === name

export type ObsidianAccess = 'read' | 'write' | 'delete'

/**
 * Whether `rel` (relative to .obsidian/) may be accessed so: settings files and plugin data read/write, snippets
 * read/write/delete, themes and plugin code read only. Plugin code (main.js) is never written from the window.
 */
export function obsidianAllowed(rel: string, access: ObsidianAccess): boolean {
  if (typeof rel !== 'string') return false
  const parts = rel.split('/')
  if (!parts.every(ok)) return false
  if (parts.length === 1) return CONFIG.test(parts[0]) && access !== 'delete'
  if (parts[0] === 'snippets' && parts.length === 2) return /\.css$/i.test(parts[1])
  if (parts[0] === 'themes' && parts.length === 3) return access === 'read' && (parts[2] === 'theme.css' || parts[2] === 'manifest.json')
  if (parts[0] === 'plugins' && parts.length === 3) {
    if (parts[2] === 'data.json') return access !== 'delete'
    return access === 'read' && ['manifest.json', 'main.js', 'styles.css'].includes(parts[2])
  }
  return false
}

/** Folders whose entries the window may list: 'snippets' (css files), 'themes' and 'plugins' (subfolders). */
export const OBSIDIAN_LISTS = ['snippets', 'themes', 'plugins'] as const
