// REST API (/api/<vault>/...) and MCP server (/mcp/<vault>) over the vault's documents. Both use the same operations.
import { formatDate, noteTags, outgoing, linkResolver, pathError, search, splitFrontmatter, zonedNow } from './notes.ts'

export type FileRow = { id: string; path: string; hash?: string }
export type Kind = 'note' | 'canvas' | 'base' | 'attachment'

/** What the vault object gives the API: plain reads, and writes that reach connected editors. */
export interface Store {
  user: string
  readOnly: boolean
  timezone: string
  files(): FileRow[]
  text(id: string): string
  blob(hash: string): Promise<ReadableStream | Uint8Array | null> | ReadableStream | Uint8Array | null
  blobSizes(): Promise<Map<string, number>> | Map<string, number>
  settings(): Record<string, unknown>
  /** Every note's path and text; the vault object keeps it until something changes. */
  notes(): { path: string; text: string }[]
  /** Creates the file or changes its text (minimal diff); `append` adds to the end. */
  write(path: string, text: string, append: boolean): { id: string; created: boolean }
  /** Moves the file to the shared trash. */
  remove(id: string): void
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const kindOf = (path: string): Kind => {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
  return ext === '.md' ? 'note' : ext === '.canvas' ? 'canvas' : ext === '.base' ? 'base' : 'attachment'
}

const MAX_TEXT = 1_000_000

const find = (store: Store, path: string) => store.files().find((f) => f.path === path)
const mustFind = (store: Store, path: string) => {
  const f = find(store, path)
  if (!f) throw new ApiError(404, `Нет файла ${path}`)
  return f
}
const writable = (store: Store) => {
  if (store.readOnly) throw new ApiError(403, 'Токен только для чтения')
}
const notes = (store: Store) => store.notes()

export async function listFiles(store: Store, folder = '') {
  const sizes = await store.blobSizes()
  const prefix = folder.replace(/^\/+|\/+$/g, '')
  return store
    .files()
    .filter((f) => !prefix || f.path.startsWith(`${prefix}/`))
    .map((f) => ({ path: f.path, kind: f.hash ? 'attachment' : kindOf(f.path), ...(f.hash ? { size: sizes.get(f.hash) } : {}) }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export function readText(store: Store, path: string): string {
  const f = mustFind(store, path)
  if (f.hash) throw new ApiError(415, 'Это вложение, а не текстовый файл')
  return store.text(f.id)
}

export function writeFile(store: Store, path: string, text: string, append: boolean) {
  writable(store)
  const error = pathError(path)
  if (error) throw new ApiError(400, error)
  const kind = kindOf(path)
  if (kind === 'attachment' || (append && kind === 'canvas')) throw new ApiError(415, 'Можно писать только заметки (.md), базы (.base) и холсты (.canvas)')
  if (find(store, path)?.hash) throw new ApiError(409, 'По этому пути лежит вложение')
  if (text.length > MAX_TEXT) throw new ApiError(413, 'Слишком длинный текст')
  if (kind === 'canvas') {
    try {
      JSON.parse(text)
    } catch {
      throw new ApiError(400, 'Холст должен быть JSON')
    }
  }
  return store.write(path, text, append)
}

export function deleteFile(store: Store, path: string) {
  writable(store)
  store.remove(mustFind(store, path).id)
}

export const searchNotes = (store: Store, q: string) => search(notes(store), q)

export function backlinks(store: Store, path: string): string[] {
  mustFind(store, path)
  const resolve = linkResolver(store.files().map((f) => f.path))
  return notes(store)
    .filter((n) => n.path !== path && outgoing(n.text, resolve).has(path))
    .map((n) => n.path)
}

export function tags(store: Store): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const n of notes(store)) for (const t of noteTags(n.text)) counts[t] = (counts[t] ?? 0) + 1
  return counts
}

export const properties = (store: Store, path: string) => splitFrontmatter(readText(store, path)).props

/** Appends to today's daily note (folder and name format from the vault's settings), creating it when missing. */
export function dailyAppend(store: Store, text: string): string {
  const s = store.settings()
  const folder = typeof s.dailyFolder === 'string' ? s.dailyFolder.trim().replace(/^\/+|\/+$/g, '') : ''
  const format = typeof s.dailyFormat === 'string' && s.dailyFormat.trim() ? s.dailyFormat : 'YYYY-MM-DD'
  const tz = typeof s.timezone === 'string' && s.timezone.trim() ? s.timezone.trim() : store.timezone // the team's zone, set by the app
  const path = `${folder ? `${folder}/` : ''}${formatDate(zonedNow(tz), format)}.md`
  writeFile(store, path, text, true)
  return path
}

// --- REST ---

const json = (value: unknown, status = 200) => Response.json(value, { status })

/** `/api/<vault>/<endpoint>`; `endpoint` is the part after the vault. */
export async function handleApi(req: Request, endpoint: string, store: Store): Promise<Response> {
  const url = new URL(req.url)
  const path = url.searchParams.get('path') ?? ''
  const route = `${req.method} ${endpoint}`
  try {
    switch (route) {
      case 'GET files':
        return json(await listFiles(store, url.searchParams.get('folder') ?? ''))
      case 'GET file': {
        const f = mustFind(store, path)
        if (!f.hash) return new Response(store.text(f.id), { headers: { 'Content-Type': kindOf(path) === 'canvas' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8' } })
        const bytes = await store.blob(f.hash)
        if (!bytes) throw new ApiError(404, 'Вложение ещё не загружено на сервер')
        return new Response(bytes as BodyInit, { headers: { 'Content-Type': 'application/octet-stream' } })
      }
      case 'PUT file':
      case 'POST append':
        return json(writeFile(store, path, await req.text(), endpoint === 'append'))
      case 'DELETE file':
        deleteFile(store, path)
        return json({ deleted: path })
      case 'GET search':
        return json(searchNotes(store, url.searchParams.get('q') ?? ''))
      case 'GET backlinks':
        return json(backlinks(store, path))
      case 'GET tags':
        return json(tags(store))
      case 'GET properties':
        return json(properties(store, path))
      case 'POST daily/append':
        return json({ path: dailyAppend(store, await req.text()) })
    }
    return json({ error: 'Нет такого метода' }, 404)
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status)
    throw e
  }
}

// --- MCP (Streamable HTTP; every answer is a plain JSON response) ---

const str = (description: string) => ({ type: 'string', description })
const TOOLS = [
  { name: 'list_files', description: 'Список файлов хранилища (путь, тип, размер вложений).', inputSchema: { type: 'object', properties: { folder: str('Только эта папка (необязательно)') } } },
  { name: 'read_file', description: 'Текст заметки (.md) или базы (.base), JSON холста (.canvas).', inputSchema: { type: 'object', properties: { path: str('Путь в хранилище, например Проекты/План.md') }, required: ['path'] } },
  { name: 'write_file', description: 'Создать файл или заменить его текст целиком. Коллеги видят правку сразу.', inputSchema: { type: 'object', properties: { path: str('Путь, например Входящие/Идея.md'), content: str('Новый текст файла') }, required: ['path', 'content'] } },
  { name: 'append_to_file', description: 'Дописать текст в конец заметки (создаёт её, если нет).', inputSchema: { type: 'object', properties: { path: str('Путь заметки'), content: str('Текст') }, required: ['path', 'content'] } },
  { name: 'search', description: 'Поиск заметок, содержащих все слова запроса (в тексте или пути).', inputSchema: { type: 'object', properties: { query: str('Слова для поиска') }, required: ['query'] } },
  { name: 'get_backlinks', description: 'Заметки, которые ссылаются на файл.', inputSchema: { type: 'object', properties: { path: str('Путь файла') }, required: ['path'] } },
  { name: 'daily_append', description: 'Дописать текст в сегодняшнюю ежедневную заметку (создаёт её, если нет).', inputSchema: { type: 'object', properties: { content: str('Текст') }, required: ['content'] } },
  { name: 'delete_file', description: 'Удалить файл в общую корзину (его можно восстановить в приложении).', inputSchema: { type: 'object', properties: { path: str('Путь файла') }, required: ['path'] } },
]

async function callTool(store: Store, name: string, a: Record<string, unknown>): Promise<string> {
  const s = (key: string) => {
    if (typeof a[key] !== 'string') throw new ApiError(400, `Нужен параметр ${key}`)
    return a[key] as string
  }
  const out = (v: unknown) => JSON.stringify(v, null, 2)
  switch (name) {
    case 'list_files':
      return out(await listFiles(store, typeof a.folder === 'string' ? a.folder : ''))
    case 'read_file':
      return readText(store, s('path'))
    case 'write_file':
      return out(writeFile(store, s('path'), s('content'), false))
    case 'append_to_file':
      return out(writeFile(store, s('path'), s('content'), true))
    case 'search':
      return out(searchNotes(store, s('query')))
    case 'get_backlinks':
      return out(backlinks(store, s('path')))
    case 'daily_append':
      return `Добавлено в ${dailyAppend(store, s('content'))}`
    case 'delete_file':
      deleteFile(store, s('path'))
      return `Удалено в корзину: ${a.path}`
  }
  throw new ApiError(400, `Нет инструмента ${name}`)
}

export async function handleMcp(req: Request, store: Store): Promise<Response> {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } })
  const msg = (await req.json().catch(() => null)) as { id?: string | number; method?: string; params?: Record<string, unknown> } | null
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
  }
  if (msg.id === undefined) return new Response(null, { status: 202 }) // a notification
  const reply = (result: unknown) => json({ jsonrpc: '2.0', id: msg.id, result })
  const p = msg.params ?? {}
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof p.protocolVersion === 'string' ? p.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'bedrock', version: '1.0.0' },
        instructions: 'Хранилище заметок Bedrock (формат Obsidian). Пути — относительно корня хранилища, заметки — Markdown.',
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: TOOLS })
    case 'tools/call':
      try {
        const text = await callTool(store, String(p.name), (p.arguments ?? {}) as Record<string, unknown>)
        return reply({ content: [{ type: 'text', text }] })
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        return reply({ content: [{ type: 'text', text: e.message }], isError: true })
      }
  }
  return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
}
