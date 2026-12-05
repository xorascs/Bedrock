// What [[ autocompletion offers after the name: headings (#), blocks (#^), vault-wide heading (##) and block (^^) search.
import { type Heading, headings } from './links.ts'

/** A note as completion sees it: the name to link with, its whole text and its aliases. */
export type LinkNote = { id: string; name: string; text: string; aliases: string[] }

/** A paragraph, list item, quote or table; `line` is its last line (0-based, in the whole text). */
export type Block = { line: number; text: string; id: string | null; separate: boolean }

export type LinkQuery =
  | { kind: 'notes'; query: string }
  | { kind: 'headings'; note: string; query: string; offset: number }
  | { kind: 'blocks'; note: string; query: string; offset: number }
  | { kind: 'vaultHeadings'; query: string }
  | { kind: 'vaultBlocks'; query: string }

/** What was typed after [[ (up to the cursor). `offset`: where the part to replace starts. */
export function parseLinkQuery(typed: string): LinkQuery {
  if (typed.startsWith('^^')) return { kind: 'vaultBlocks', query: typed.slice(2).trim() }
  if (typed.startsWith('##')) return { kind: 'vaultHeadings', query: typed.slice(2).trim() }
  const hash = typed.indexOf('#')
  if (hash < 0) return { kind: 'notes', query: typed }
  const note = typed.slice(0, hash).trim()
  if (typed[hash + 1] === '^') return { kind: 'blocks', note, query: typed.slice(hash + 2), offset: hash + 2 }
  return { kind: 'headings', note, query: typed.slice(hash + 1), offset: hash + 1 }
}

const BLOCK_ID = /\s\^([A-Za-z0-9-]+)\s*$/

/** Lines taken by the frontmatter (0 when there is none). */
function frontmatterLines(lines: string[]): number {
  if (lines[0]?.trimEnd() !== '---') return 0
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
  return end < 0 ? 0 : end + 1
}

/** Blocks a [[Note#^id]] can point at, outside code and frontmatter. */
export function noteBlocks(text: string): Block[] {
  const lines = text.split('\n')
  const out: Block[] = []
  let para: string[] = []
  let fence = false
  const flush = (last: number) => {
    if (!para.length) return
    const raw = para.join(' ')
    const id = BLOCK_ID.exec(para[para.length - 1])?.[1] ?? null
    out.push({ line: last, text: raw.replace(BLOCK_ID, '').trim(), id, separate: /^\s*[|>]/.test(para[0]) })
    para = []
  }
  for (let i = frontmatterLines(lines); i < lines.length; i++) {
    const l = lines[i]
    if (/^\s*(```|~~~)/.test(l)) {
      flush(i - 1)
      fence = !fence
      continue
    }
    if (fence) continue
    const standalone = /^\^([A-Za-z0-9-]+)$/.exec(l.trim())
    if (!l.trim() || /^#{1,6}\s/.test(l) || standalone) {
      flush(i - 1)
      const above = out[out.length - 1]
      if (standalone && above && !above.id) above.id = standalone[1] // a list, quote or table's id on its own line
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s/.test(l)) {
      flush(i - 1)
      para = [l.replace(/^\s*([-*+]|\d+[.)])\s+(\[.\]\s+)?/, '')]
      flush(i)
      continue
    }
    para.push(l)
  }
  flush(lines.length - 1)
  return out
}

/** The edit of a block's last line that gives it `id` (quotes and tables get it on a line of its own). */
export function withBlockId(line: string, block: Pick<Block, 'separate'>, id: string): string {
  return block.separate ? `${line}\n\n^${id}` : `${line.trimEnd()} ^${id}`
}

export function newBlockId(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(6, '0')
}

/** Every word of `query` occurs in `text` (case-insensitive). */
export function matchesWords(text: string, query: string): boolean {
  const t = text.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w))
}

export function searchHeadings(notes: LinkNote[], query: string, limit = 50): { note: LinkNote; heading: Heading }[] {
  const out: { note: LinkNote; heading: Heading }[] = []
  for (const note of notes) {
    for (const heading of headings(note.text)) {
      if (matchesWords(heading.text, query)) out.push({ note, heading })
      if (out.length >= limit) return out
    }
  }
  return out
}

export function searchBlocks(notes: LinkNote[], query: string, limit = 50): { note: LinkNote; block: Block }[] {
  if (!query.trim()) return []
  const out: { note: LinkNote; block: Block }[] = []
  for (const note of notes) {
    for (const block of noteBlocks(note.text)) {
      if (matchesWords(block.text, query)) out.push({ note, block })
      if (out.length >= limit) return out
    }
  }
  return out
}
