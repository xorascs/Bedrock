// A vault's files on Android: app-private storage (Directory.Data), vaults/<id>/files/… for the vault itself and
// vaults/<id>/state/<doc>.bin for the Yjs state. Paths come from the network, so every one passes the desktop's rules.
import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { type ObsidianAccess, obsidianAllowed } from '../../app/src/main/obsidianPaths.ts'
import { accepted, hidden, vaultPathOk } from '../../app/src/main/vaultPaths.ts'

const data = Directory.Data
const ID = /^[\w-]{1,64}$/

/** Minimal Capacitor Filesystem subset used by the bridge (injectable for unit tests). */
export type FilesystemLike = Pick<typeof Filesystem, 'getUri' | 'readFile' | 'writeFile' | 'readdir' | 'stat' | 'rename' | 'deleteFile' | 'rmdir'>

function toBase64Sync(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
export async function toBase64(bytes: Uint8Array): Promise<string> {
  if (bytes.length < 256 * 1024 || typeof FileReader === 'undefined') return toBase64Sync(bytes)
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>]))
  })
  return url.slice(url.indexOf(',') + 1)
}
export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
export const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, '0')).join('')

const missing = (e: unknown) => /does not exist|not found|no such file/i.test(String((e as Error)?.message ?? e))
type Stat = { ctime: number; mtime: number; size: number }

/** Creates the mobile vault/state/.obsidian file layer over any Capacitor-compatible Filesystem. */
export function createFiles(fs: FilesystemLike, convertFileSrc: (uri: string) => string) {
  let root = '' // vaults/<id>
  let allTypes = false
  let dataUri = '' // file:///data/user/0/app.bedrock/files

  async function openVault(id: string) {
    if (!ID.test(id)) throw new Error(`Refused vault id: ${String(id)}`)
    root = `vaults/${id}`
    dataUri = (await fs.getUri({ directory: data, path: '' })).uri.replace(/\/$/, '')
  }
  async function deleteVault(id: string) {
    if (!ID.test(id)) throw new Error(`Refused vault id: ${String(id)}`)
    if (root === `vaults/${id}`) root = ''
    await fs.rmdir({ path: `vaults/${id}`, directory: data, recursive: true }).catch((e) => {
      if (!missing(e)) throw e
    })
  }
  const setAllTypes = (on: boolean) => void (allTypes = on)

  function file(rel: unknown): string {
    if (!root || !vaultPathOk(rel, allTypes)) throw new Error(`Refused path: ${String(rel)}`)
    return `${root}/files/${rel}`
  }
  function stateFile(id: unknown): string {
    if (!root || typeof id !== 'string' || !ID.test(id)) throw new Error(`Refused id: ${String(id)}`)
    return `${root}/state/${id}.bin`
  }
  function obsidianFile(rel: unknown, access: ObsidianAccess): string {
    if (!root || typeof rel !== 'string' || !obsidianAllowed(rel, access)) throw new Error(`Refused .obsidian path: ${String(rel)}`)
    return `${root}/files/.obsidian/${rel}`
  }

  async function readText(path: string): Promise<string | null> {
    try {
      return (await fs.readFile({ path, directory: data, encoding: Encoding.UTF8 })).data as string
    } catch (e) {
      if (missing(e)) return null
      throw e
    }
  }
  async function readBytesAt(path: string): Promise<Uint8Array | null> {
    try {
      return fromBase64((await fs.readFile({ path, directory: data })).data as string)
    } catch (e) {
      if (missing(e)) return null
      throw e
    }
  }
  // shortcut: writes are not atomic (Filesystem has no rename-over); nothing else writes these private files, upgrade if a crash mid-write shows up
  // Concurrent writeFile(..., recursive: true) into the same new folder can race on Android's File.mkdirs() (OS-PLUG-FILE-0011); retry once.
  const mkdirRace = (e: unknown) => /Missing parent directory|OS-PLUG-FILE-0011/i.test(String((e as Error)?.message ?? e))
  async function writeRetry(op: () => Promise<unknown>) {
    try {
      await op()
    } catch (e) {
      if (!mkdirRace(e)) throw e
      await op()
    }
  }
  const writeText = (path: string, text: string) => writeRetry(() => fs.writeFile({ path, directory: data, data: text, encoding: Encoding.UTF8, recursive: true }))
  const writeBytesAt = async (path: string, bytes: Uint8Array) => {
    // Synchronous base64 for < 256 KB so Yjs writeState reaches native Filesystem immediately inside Android's pause handler.
    const b64 = bytes.length < 256 * 1024 ? toBase64Sync(bytes) : await toBase64(bytes)
    await writeRetry(() => fs.writeFile({ path, directory: data, data: b64, recursive: true }))
  }

  /** Every synced file of the vault (not hidden, of an accepted type) with its times and size. */
  async function walk(dir = '', out = new Map<string, Stat>()): Promise<Map<string, Stat>> {
    let entries
    try {
      entries = (await fs.readdir({ path: `${root}/files${dir ? `/${dir}` : ''}`, directory: data })).files
    } catch (e) {
      if (missing(e)) return out
      throw e
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue // .obsidian, temp files
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.type === 'directory') await walk(rel, out)
      else if (accepted(e.name, allTypes) && !hidden(rel)) out.set(rel, { ctime: e.ctime ?? e.mtime, mtime: e.mtime, size: e.size })
    }
    return out
  }

  /** Folders hold files only here: one left empty by a move or delete goes too. */
  async function pruneEmpty(rel: string) {
    let dir = rel.slice(0, rel.lastIndexOf('/'))
    while (dir) {
      try {
        const { files } = await fs.readdir({ path: `${root}/files/${dir}`, directory: data })
        if (files.length) return
        await fs.rmdir({ path: `${root}/files/${dir}`, directory: data })
      } catch {
        return
      }
      dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
    }
  }

  const vaultFiles = {
    list: async () => [...(await walk()).keys()],
    stats: async () => Object.fromEntries(await walk()),
    read: async (rel: string) => readText(file(rel)),
    write: async (rel: string, text: string) => writeText(file(rel), String(text)),
    readBytes: async (rel: string) => readBytesAt(file(rel)),
    writeBytes: async (rel: string, bytes: Uint8Array) => writeBytesAt(file(rel), bytes),
    fileInfo: async (rel: string) => {
      const bytes = await readBytesAt(file(rel))
      return bytes ? { hash: await sha256(bytes), size: bytes.length } : null
    },
    rename: async (from: string, to: string) => {
      const source = file(from)
      const target = file(to)
      const taken = await fs.stat({ path: target, directory: data }).then(() => true, () => false)
      if (taken) throw new Error(`Not renaming ${from}: ${to} already exists`) // never overwrite someone's note
      try {
        await fs.rename({ from: source, to: target, directory: data, toDirectory: data })
      } catch (e) {
        if (!missing(e)) throw e
      }
      await pruneEmpty(from)
    },
    trash: async (rel: string) => {
      await fs.deleteFile({ path: file(rel), directory: data }).catch((e) => {
        if (!missing(e)) throw e
      }) // the vault's own trash keeps it (shared, 30 days); Android has no system trash for app files
      await pruneEmpty(rel)
    },
    /** What <img>, <audio>, PDF.js load: Capacitor serves app files to its WebView under https://localhost/_capacitor_file_/. */
    url: (rel: string) => convertFileSrc(`${dataUri}/${root}/files/${rel.split('/').map(encodeURIComponent).join('/')}`),
  }

  const vaultState = {
    read: async (id: string) => readBytesAt(stateFile(id)),
    write: async (id: string, state: Uint8Array) => writeBytesAt(stateFile(id), state),
    delete: async (id: string) => fs.deleteFile({ path: stateFile(id), directory: data }).catch(() => {}),
  }

  const obsidianFiles = {
    read: async (rel: string) => readText(obsidianFile(rel, 'read')),
    write: async (rel: string, text: string) => writeText(obsidianFile(rel, 'write'), String(text)),
    remove: async (rel: string) => fs.deleteFile({ path: obsidianFile(rel, 'delete'), directory: data }).catch(() => {}),
    list: async (dir: '' | 'snippets' | 'themes' | 'plugins'): Promise<string[] | null> => {
      if (!root || !['', 'snippets', 'themes', 'plugins'].includes(dir)) throw new Error('Refused .obsidian folder')
      try {
        const { files } = await fs.readdir({ path: `${root}/files/.obsidian${dir ? `/${dir}` : ''}`, directory: data })
        return files.filter((e) => !e.name.startsWith('.') && (dir === 'snippets' ? e.type === 'file' && /\.css$/i.test(e.name) : dir === '' || e.type === 'directory')).map((e) => e.name)
      } catch (e) {
        if (missing(e)) return dir === '' ? null : []
        throw e
      }
    },
  }

  return { openVault, deleteVault, setAllTypes, vaultFiles, vaultState, obsidianFiles }
}

const live = createFiles(Filesystem, (u) => Capacitor.convertFileSrc(u))
export const openVault = live.openVault
export const deleteVault = live.deleteVault
export const setAllTypes = live.setAllTypes
export const vaultFiles = live.vaultFiles
export const vaultState = live.vaultState
export const obsidianFiles = live.obsidianFiles
