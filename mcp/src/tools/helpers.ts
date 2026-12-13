// Shared schema builders, argument validators, and path/note helpers for Bedrock MCP tools.
import { resolveLink } from '../../../app/src/renderer/src/links.ts'
import { pathError } from '../../../server/src/notes.ts'
import { ToolError, type JsonSchema } from '../protocol.ts'
import type { BedrockStore } from '../vault-store.ts'

export const str = (description: string) => ({ type: 'string', description })
export const num = (description: string) => ({ type: 'number', description })
export const bool = (description: string) => ({ type: 'boolean', description })
export const strArr = (description: string) => ({ type: 'array', items: { type: 'string' }, description })
export const enumProp = (values: readonly string[], description: string) => ({ type: 'string', enum: [...values], description })
export const schema = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
})

export function reqStr(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`Обязательный строковый параметр: ${key}`)
  return v
}

export function optStr(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new ToolError(`Параметр ${key} должен быть строкой`)
  return v
}

export function optNum(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolError(`Параметр ${key} должен быть числом`)
  return v
}

export function optBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'boolean') throw new ToolError(`Параметр ${key} должен быть boolean`)
  return v
}

export function optStrArr(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new ToolError(`Параметр ${key} должен быть массивом строк`)
  return v
}

export const jsonOut = (value: unknown): string => JSON.stringify(value, null, 2)

export function validateNewPath(path: string): string {
  const clean = path.trim().replace(/^\/+/, '')
  const err = pathError(clean)
  if (err) throw new ToolError(err)
  return clean
}

/** Resolves an existing vault file by exact path or wikilink/short name (e.g. "План" -> "Проекты/План.md"). */
export async function resolveExistingPath(store: BedrockStore, rawPath: string, fromPath?: string): Promise<string> {
  const clean = rawPath.trim().replace(/^\/+/, '')
  if (!clean) throw new ToolError('Путь файла не может быть пустым')
  if (await store.fileExists(clean)) return clean
  const resolved = await store.resolvePath(clean, fromPath)
  if (resolved) return resolved
  throw await store.missingFileError(clean)
}

export function normalizeNotePath(rawPath: string): string {
  const clean = rawPath.trim().replace(/^\/+/, '')
  return /\.(md|base|canvas)$/i.test(clean) ? clean : `${clean}.md`
}

export function splitLinesWithNumbers(text: string, startLine = 1, endLine?: number, withNumbers = false): { text: string; totalLines: number; startLine: number; endLine: number } {
  const lines = text.split('\n')
  const totalLines = lines.length
  const from = Math.max(1, startLine)
  const to = Math.min(totalLines, endLine ?? totalLines)
  if (from > to) return { text: '', totalLines, startLine: from, endLine: to }
  const slice = lines.slice(from - 1, to)
  const formatted = withNumbers ? slice.map((l, idx) => `${from + idx}: ${l}`).join('\n') : slice.join('\n')
  return { text: formatted, totalLines, startLine: from, endLine: to }
}

export function makeNoteResolver(notes: { id: string; path: string; text: string }[]): (target: string) => string | null {
  const list = notes.map((n) => ({ id: n.id, path: n.path }))
  const byId = new Map(notes.map((n) => [n.id, n.text]))
  return (target: string) => {
    const hit = resolveLink(target, list)
    return hit ? (byId.get(hit.id) ?? null) : null
  }
}
