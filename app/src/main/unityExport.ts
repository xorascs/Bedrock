// "Export to Unity": writes a calc table into the vault's Unity project folder (a personal setting, never synced).
// Only data files, only inside that folder: no absolute paths, no "..", no symlinked way out.
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'

export const UNITY_EXTS = ['.json', '.csv', '.txt']
const MAX_BYTES = 10 * 1024 * 1024
const MAX_READ_BYTES = 5 * 1024 * 1024

const inside = (root: string, p: string) => {
  const r = relative(root, p)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

/** The file a relative export path names under root, or an error (checked by name only; see writeUnityExport). */
export function unityTarget(root: string, rel: unknown): { path: string } | { error: string } {
  if (typeof rel !== 'string' || !rel.trim() || rel.length > 500 || rel.includes('\0')) return { error: 'Пустой или слишком длинный путь' }
  const clean = rel.trim()
  if (isAbsolute(clean) || /^[a-z]:/i.test(clean) || /^[\\/]/.test(clean)) return { error: 'Путь должен быть относительным к папке проекта Unity' }
  const parts = clean.split(/[\\/]+/)
  if (parts.some((p) => p === '..' || p === '.' || p.includes(':') || /[<>"|?*]/.test(p) || /[. ]$/.test(p))) return { error: 'Недопустимое имя в пути' }
  if (!UNITY_EXTS.includes(extname(clean).toLowerCase())) return { error: `Можно писать только ${UNITY_EXTS.join(', ')}` }
  const path = resolve(root, ...parts)
  return inside(root, path) && path !== root ? { path } : { error: 'Путь выходит за папку проекта Unity' }
}

/** Writes content to root/rel after resolving symlinks on the way; returns the absolute path written. */
export async function writeUnityExport(root: string, rel: unknown, content: unknown): Promise<string> {
  if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_BYTES) throw new Error('Слишком большой файл')
  const realRoot = await realpath(root)
  const t = unityTarget(realRoot, rel)
  if ('error' in t) throw new Error(t.error)
  // The deepest folder that exists must already be inside: mkdir follows symlinks, so check before creating anything.
  let existing = dirname(t.path)
  while (!existsSync(existing) && existing !== dirname(existing)) existing = dirname(existing)
  if (!inside(realRoot, await realpath(existing))) throw new Error('Путь выходит за папку проекта Unity')
  await mkdir(dirname(t.path), { recursive: true })
  if (!inside(realRoot, await realpath(dirname(t.path)))) throw new Error('Путь выходит за папку проекта Unity')
  if (existsSync(t.path) && (await lstat(t.path)).isSymbolicLink()) throw new Error('Файл — символическая ссылка')
  await writeFile(t.path, content, 'utf8')
  return t.path.split(sep).join('/')
}

/** Resolves a relative file strictly inside root for read/open (no traversal, no symlink escape). */
export async function resolveUnityLocalPath(root: string, rel: unknown): Promise<string | null> {
  if (typeof rel !== 'string' || !rel.trim() || rel.length > 500 || rel.includes('\0')) return null
  const clean = rel.trim()
  if (isAbsolute(clean) || /^[a-z]:/i.test(clean) || /^[\\/]/.test(clean)) return null
  const parts = clean.split(/[\\/]+/)
  if (parts.some((p) => !p || p === '..' || p === '.' || p.includes(':') || /[<>"|?*]/.test(p))) return null
  try {
    const realRoot = await realpath(root)
    const candidate = resolve(realRoot, ...parts)
    if (!inside(realRoot, candidate) || candidate === realRoot || !existsSync(candidate)) return null
    const st = await lstat(candidate)
    if (st.isSymbolicLink() || !st.isFile()) return null
    const real = await realpath(candidate)
    return inside(realRoot, real) ? real : null
  } catch {
    return null
  }
}

/** Reads a file from the local Unity folder (up to 5 MB), returning null when absent or outside root. */
export async function readUnityLocalFile(root: string, rel: unknown, binary = false): Promise<{ text?: string; bytes?: Uint8Array; size: number } | null> {
  const full = await resolveUnityLocalPath(root, rel)
  if (!full) return null
  const st = await stat(full)
  if (st.size > MAX_READ_BYTES) throw new Error('Файл больше 5 МБ')
  if (binary) {
    const buf = await readFile(full)
    return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), size: buf.byteLength }
  }
  const text = await readFile(full, 'utf8')
  return { text, size: st.size }
}
