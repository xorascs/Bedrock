// Pure helpers for files and folders: the explorer tree, sorting, filtering, link text, locations and exclusions.
// No Yjs and no window here, so node tests can import this file.

export type FileRef = { id: string; path: string }
export type Stats = Record<string, { ctime: number; mtime: number; size: number }>
export type FolderNode = { name: string; path: string; folders: Map<string, FolderNode>; files: FileRef[] }
export type SortMode = 'name-asc' | 'name-desc' | 'mtime-new' | 'mtime-old' | 'ctime-new' | 'ctime-old'
export type LastEdit = { by: string; at: number }

/** 'A/B/c.md' -> 'A/B/'; '' at the root. */
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
/** 'A/B/c.md' -> 'c.md'; 'A/B/' -> 'B'. */
export const baseName = (path: string) => path.replace(/\/$/, '').split('/').pop()!
/** 'Daily' -> 'Daily/', '' -> ''. */
export const folderPrefix = (folder: string) => {
  const f = folder.trim().replace(/^[/\\]+|[/\\]+$/g, '')
  return f ? `${f}/` : ''
}
/** Name without the .md of a note (attachments keep their extension). */
const shownName = (path: string) => baseName(path).replace(/\.md$/i, '')

/** Folders containing a file or folder: 'A/B/c.md' -> ['A/', 'A/B/'], 'A/B/' -> ['A/']. */
export function ancestors(path: string): string[] {
  const parts = path.split('/').filter(Boolean).slice(0, -1)
  return parts.map((_, i) => `${parts.slice(0, i + 1).join('/')}/`)
}

/** Leaves out items inside a folder that is in the list too (moving or deleting the folder takes them along). */
export function outermost<T>(items: T[], pathOf: (item: T) => string): T[] {
  const folders = items.map(pathOf).filter((p) => p.endsWith('/'))
  return items.filter((item) => {
    const p = pathOf(item)
    return !folders.some((f) => f !== p && p.startsWith(f))
  })
}

/** Folders from file paths plus explicit (possibly empty) folders ('A/B/'). */
export function buildTree(files: FileRef[], folders: Iterable<string> = []): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: new Map(), files: [] }
  const dir = (parts: string[]) => {
    let d = root
    for (const part of parts) {
      if (!d.folders.has(part)) d.folders.set(part, { name: part, path: `${d.path}${part}/`, folders: new Map(), files: [] })
      d = d.folders.get(part)!
    }
    return d
  }
  for (const f of folders) dir(f.split('/').filter(Boolean))
  for (const f of files) dir(f.path.split('/').slice(0, -1)).files.push(f)
  return root
}

/** Every folder ('A/', 'A/B/') that holds a file or is listed explicitly. */
export function allFolders(files: { path: string }[], folders: Iterable<string> = []): Set<string> {
  const out = new Set<string>()
  const add = (path: string) => {
    const parts = path.split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) out.add(`${parts.slice(0, i).join('/')}/`)
  }
  for (const f of files) add(folderOf(f.path))
  for (const f of folders) add(f)
  return out
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) // one for all: localeCompare with options builds one per call
const byName = collator.compare

export function sortFiles(files: FileRef[], mode: SortMode, stats: Stats): FileRef[] {
  const [key, dir] = mode.split('-') as ['name' | 'mtime' | 'ctime', string]
  const name = (a: FileRef, b: FileRef) => byName(baseName(a.path), baseName(b.path))
  if (key === 'name') return [...files].sort((a, b) => (dir === 'asc' ? name(a, b) : name(b, a)))
  const t = (f: FileRef) => stats[f.path]?.[key] ?? 0
  return [...files].sort((a, b) => (dir === 'new' ? t(b) - t(a) : t(a) - t(b)) || name(a, b))
}

/** Folders always by name (as in Obsidian), reversed for Z→A. */
export function sortFolders(folders: FolderNode[], mode: SortMode): FolderNode[] {
  return [...folders].sort((a, b) => (mode === 'name-desc' ? byName(b.name, a.name) : byName(a.name, b.name)))
}

/** Rows in display order: folder paths and file ids (for Shift-click ranges). */
export function visibleKeys(dir: FolderNode, isOpen: (path: string) => boolean, mode: SortMode, stats: Stats, out: string[] = []): string[] {
  for (const f of sortFolders([...dir.folders.values()], mode)) {
    out.push(f.path)
    if (isOpen(f.path)) visibleKeys(f, isOpen, mode, stats, out)
  }
  for (const f of sortFiles(dir.files, mode, stats)) out.push(f.id)
  return out
}

export type FlatTreeRow =
  | { kind: 'folder'; key: string; folder: FolderNode; depth: number }
  | { kind: 'file'; key: string; file: FileRef; folder: string; depth: number }

/** Flattens the open folder tree in display order so large vaults can virtualize the visible slice. */
export function flattenTree(dir: FolderNode, isOpen: (path: string) => boolean, mode: SortMode, stats: Stats, depth = 0, out: FlatTreeRow[] = []): FlatTreeRow[] {
  for (const f of sortFolders([...dir.folders.values()], mode)) {
    out.push({ kind: 'folder', key: f.path, folder: f, depth })
    if (isOpen(f.path)) flattenTree(f, isOpen, mode, stats, depth + 1, out)
  }
  for (const file of sortFiles(dir.files, mode, stats)) {
    out.push({ kind: 'file', key: file.id, file, folder: dir.path, depth })
  }
  return out
}

/** Inclusive-exclusive visible index range and spacer heights for a fixed-row-height virtual list. */
export function visibleSlice(total: number, rowHeight: number, scrollTop: number, viewportHeight: number, overscan = 10) {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0 }
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const visible = Math.ceil(Math.max(viewportHeight, rowHeight) / rowHeight) + overscan * 2
  const end = Math.min(total, start + visible)
  return { start, end, topPad: start * rowHeight, bottomPad: (total - end) * rowHeight }
}

/** Keys from `anchor` to `target` inclusive, in display order. */
export function rangeKeys(order: string[], anchor: string, target: string): string[] {
  const a = order.indexOf(anchor)
  const b = order.indexOf(target)
  if (a < 0 || b < 0) return [target]
  return order.slice(Math.min(a, b), Math.max(a, b) + 1)
}

/** Explorer filter: every word must occur in the full path, "-word" must not (case-insensitive); null for no filter. */
export function pathFilter(query: string): ((path: string) => boolean) | null {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w && w !== '-')
  if (!words.length) return null
  const want = words.filter((w) => !w.startsWith('-'))
  const not = words.filter((w) => w.startsWith('-')).map((w) => w.slice(1))
  return (path) => {
    const p = path.toLowerCase()
    return want.every((w) => p.includes(w)) && !not.some((w) => p.includes(w))
  }
}

/** Settings → Excluded files: one rule per line — a path prefix ("Archive/"), a glob ("*.pdf", "Old/**"), or /regex/. */
export function excludedMatcher(rules: string): (path: string) => boolean {
  const tests = rules
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((rule): ((path: string) => boolean) => {
      if (rule.length > 2 && rule.startsWith('/') && rule.endsWith('/')) {
        try {
          const re = new RegExp(rule.slice(1, -1), 'i')
          return (p) => re.test(p)
        } catch {
          return () => false
        }
      }
      if (/[*?]/.test(rule)) {
        const re = globRegex(rule.replace(/^\/+/, ''))
        return (p) => re.test(p)
      }
      const prefix = rule.replace(/^\/+/, '').toLowerCase()
      return (p) => p.toLowerCase().startsWith(prefix)
    })
  return (path) => tests.some((t) => t(path))
}

/** "**" any path, "*" any name part, "?" one character; a glob without "/" matches the file name anywhere. */
function globRegex(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*'
      i++
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(glob.includes('/') ? `^${re}$` : `(^|/)${re}$`, 'i')
}

/** '../C/x.md' from folder 'A/B/' to 'A/C/x.md'. */
export function relativePath(fromFolder: string, target: string): string {
  const from = fromFolder.split('/').filter(Boolean)
  const to = target.split('/')
  let i = 0
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++
  return [...from.slice(i).map(() => '..'), ...to.slice(i)].join('/')
}

export type LinkSettings = { linkFormat: string; useWikilinks: string }

/** Path string for `targetPath` as linked from `fromPath` under `linkFormat` ('shortest' | 'relative' | 'absolute'). */
export function linkTargetPath(targetPath: string, fromPath: string, files: { path: string }[], linkFormat: string): string {
  if (linkFormat === 'relative') return relativePath(folderOf(fromPath), targetPath)
  if (linkFormat !== 'absolute') {
    const name = baseName(targetPath).toLowerCase()
    if (files.filter((f) => baseName(f.path).toLowerCase() === name).length <= 1) return baseName(targetPath)
  }
  return targetPath
}

/**
 * The link to insert into the file at `fromPath` for `targetPath` (Settings → Files and links): [[…]] or […](…),
 * shortest / relative / absolute path. Prefix it with "!" to embed.
 */
export function linkText(targetPath: string, fromPath: string, files: { path: string }[], s: LinkSettings, alias = '', sub = ''): string {
  const isNote = /\.md$/i.test(targetPath)
  const target = linkTargetPath(targetPath, fromPath, files, s.linkFormat)
  if (s.useWikilinks) return `[[${isNote ? target.replace(/\.md$/i, '') : target}${sub}${alias ? `|${alias}` : ''}]]`
  const encoded = target.split('/').map(encodeURIComponent).join('/')
  return `[${alias || shownName(targetPath)}](${encoded}${sub ? encodeURI(sub) : ''})`
}

export type LocationSettings = {
  newNoteLocation: string
  newNoteFolder: string
  attachmentLocation: string
  attachmentFolder: string
  attachmentSubfolder: string
}

/** Folder for a new note: root, the current file's folder, or the chosen folder. */
export function newNoteFolder(s: LocationSettings, currentPath?: string): string {
  if (s.newNoteLocation === 'current') return currentPath ? folderOf(currentPath) : ''
  if (s.newNoteLocation === 'folder') return folderPrefix(s.newNoteFolder)
  return ''
}

/** Folder for a pasted / dropped file: root, the chosen folder, next to the current file, or a subfolder there. */
export function attachmentFolderFor(s: LocationSettings, currentPath?: string): string {
  const here = currentPath ? folderOf(currentPath) : ''
  if (s.attachmentLocation === 'root') return ''
  if (s.attachmentLocation === 'current') return here
  if (s.attachmentLocation === 'subfolder') return here + (folderPrefix(s.attachmentSubfolder) || 'attachments/')
  return folderPrefix(s.attachmentFolder)
}

/** "Who edited last" is rewritten only when the author changes or after 10 minutes (it lives in the shared file list). */
export const EDIT_REFRESH_MS = 10 * 60_000
export const shouldRecordEdit = (prev: LastEdit | undefined, by: string, now: number) => !prev || prev.by !== by || now - prev.at > EDIT_REFRESH_MS
