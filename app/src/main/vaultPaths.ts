// Which vault files the app may touch: shared by the desktop's main process and the Android bridge. Pure (tested).
// Paths come from the network (colleagues' file names), so these rules are a security boundary.

/** What the vault syncs: notes and these attachment types (never executables or other files from the network). */
export const SYNCED = /\.(md|canvas|base|png|jpe?g|gif|webp|svg|avif|bmp|pdf|mp3|wav|m4a|ogg|flac|webm|mp4|mov|mkv|ogv|3gp)$/i
/** Never written, listed or opened, whatever the settings: programs and scripts. */
// shortcut: a deny-list; Windows has more ways to run code than any list holds, so open-external also asks first.
export const EXECUTABLE = /\.(exe|msi|msp|msc|bat|cmd|com|scr|pif|cpl|dll|sys|inf|ps1|psm1|psd1|ps1xml|vbs|vbe|js|jse|wsf|wsh|wsc|hta|chm|jar|lnk|url|reg|sh|app|dmg|pkg|appref-ms|application|gadget|settingcontent-ms|library-ms|scf|xll|iso|img|vhd|vhdx|msix|appx|appinstaller|apk|aab|xapk|apks)$/i

export const hidden = (rel: string) => rel.split('/').some((part) => part.startsWith('.'))

/** A file name the vault lists and syncs; `allTypes`: the vault's shared "show all file types". */
export const accepted = (name: string, allTypes: boolean) => (allTypes ? !EXECUTABLE.test(name) : SYNCED.test(name) || /(?:^|\/)publish\.css$/i.test(name))

/** A vault-relative path the app may read and write: an accepted type, not hidden, no '..' or empty segment, no NUL. */
export function vaultPathOk(rel: unknown, allTypes: boolean): rel is string {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/')) return false
  if (rel.split('/').some((p) => !p || p === '..' || p === '.')) return false
  return accepted(rel, allTypes) && !hidden(rel)
}
