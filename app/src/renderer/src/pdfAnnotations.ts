// Pure parser and serializer for PDF highlights/notes stored in an Obsidian-compatible `<file>.pdf.md` sidecar note.
import { formatPdfLink, type PdfSelection } from './pdfHash'

export type PdfHighlightColor = 'yellow' | 'green' | 'blue' | 'pink'
export const PDF_HIGHLIGHT_COLORS: PdfHighlightColor[] = ['yellow', 'green', 'blue', 'pink']

export type PdfAnnotation = {
  id: string
  page: number
  color: PdfHighlightColor
  selection?: PdfSelection
  quote: string
  note: string
  createdAt?: number
}

type Meta = { id: string; page: number; color: PdfHighlightColor; selection?: PdfSelection; createdAt?: number }

const MARKER_RE = /^<!--\s*bedrock-pdf:(\{.*\})\s*-->$/
const ATTR_RE = /^—\s+\[\[.*#page=\d+.*\]\]$/

/** Vault-relative path of the synced Markdown sidecar note for a PDF attachment. */
export const pdfSidecarPath = (pdfPath: string): string => `${pdfPath}.md`

function parseMeta(raw: string): Meta | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    if (typeof obj.id !== 'string' || !obj.id.trim()) return null
    const page = Number(obj.page)
    if (!Number.isInteger(page) || page < 1) return null
    const color = PDF_HIGHLIGHT_COLORS.includes(obj.color as PdfHighlightColor) ? (obj.color as PdfHighlightColor) : 'yellow'
    let selection: PdfSelection | undefined
    if (Array.isArray(obj.selection) && obj.selection.length === 4 && obj.selection.every((n) => Number.isInteger(n) && n >= 0)) {
      selection = obj.selection as PdfSelection
    }
    const createdAt = typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : undefined
    return { id: obj.id.trim(), page, color, ...(selection ? { selection } : {}), ...(createdAt ? { createdAt } : {}) }
  } catch {
    return null
  }
}

type BlockRange = { ann: PdfAnnotation; startLine: number; endLine: number }

function scanBlocks(markdown: string): BlockRange[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: BlockRange[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = MARKER_RE.exec(lines[i].trim())
    if (!m) continue
    const meta = parseMeta(m[1])
    if (!meta) continue
    let j = i + 1
    const body: string[] = []
    while (j < lines.length && lines[j].startsWith('>')) {
      body.push(lines[j].replace(/^> ?/, ''))
      j++
    }
    const attrIdx = body.findIndex((l) => ATTR_RE.test(l.trim()))
    let quoteLines: string[]
    let noteLines: string[]
    if (attrIdx >= 0) {
      quoteLines = body.slice(0, attrIdx)
      noteLines = body.slice(attrIdx + 1)
      while (noteLines.length && !noteLines[0].trim()) noteLines.shift()
    } else {
      quoteLines = body
      noteLines = []
    }
    out.push({
      ann: {
        ...meta,
        quote: quoteLines.join('\n').trim(),
        note: noteLines.join('\n').trim(),
      },
      startLine: i,
      endLine: j, // exclusive
    })
    i = j - 1
  }
  return out
}

/** Reads all structured Bedrock PDF annotations from a sidecar Markdown note. */
export function parsePdfAnnotations(markdown: string): PdfAnnotation[] {
  return scanBlocks(markdown).map((b) => b.ann)
}

/** Formats one PDF annotation as a clean Obsidian-readable blockquote preceded by a hidden metadata comment. */
export function formatPdfAnnotationBlock(pdfPath: string, ann: PdfAnnotation): string {
  const meta: Meta = {
    id: ann.id,
    page: Math.max(1, Math.round(ann.page)),
    color: PDF_HIGHLIGHT_COLORS.includes(ann.color) ? ann.color : 'yellow',
    ...(ann.selection ? { selection: ann.selection } : {}),
    ...(ann.createdAt ? { createdAt: ann.createdAt } : {}),
  }
  const lines = [`<!-- bedrock-pdf:${JSON.stringify(meta)} -->`]
  const quote = ann.quote.trim()
  if (quote) {
    for (const l of quote.replace(/\r\n?/g, '\n').split('\n')) lines.push(`> ${l}`)
  }
  lines.push(`> — ${formatPdfLink(pdfPath, meta.page, meta.selection)}`)
  const note = ann.note.trim()
  if (note) {
    lines.push('>')
    for (const l of note.replace(/\r\n?/g, '\n').split('\n')) lines.push(l ? `> ${l}` : '>')
  }
  return lines.join('\n')
}

/** Inserts or updates an annotation in a sidecar Markdown document while preserving user prose and frontmatter. */
export function upsertPdfAnnotation(markdown: string, pdfPath: string, ann: PdfAnnotation): string {
  const block = formatPdfAnnotationBlock(pdfPath, ann)
  const normalized = markdown.replace(/\r\n?/g, '\n')
  if (!normalized.trim()) {
    return `---\npdf: ${JSON.stringify(pdfPath)}\n---\n\n${block}\n`
  }
  const existing = scanBlocks(normalized).find((b) => b.ann.id === ann.id)
  if (existing) {
    const lines = normalized.split('\n')
    const replacement = block.split('\n')
    lines.splice(existing.startLine, existing.endLine - existing.startLine, ...replacement)
    return lines.join('\n')
  }
  const trimmedEnd = normalized.replace(/\s+$/, '')
  return `${trimmedEnd}\n\n${block}\n`
}

/** Deletes an annotation block by id from a sidecar Markdown document while preserving everything else. */
export function deletePdfAnnotation(markdown: string, id: string): string {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const existing = scanBlocks(normalized).find((b) => b.ann.id === id)
  if (!existing) return markdown
  const lines = normalized.split('\n')
  let start = existing.startLine
  let end = existing.endLine
  while (end < lines.length && lines[end].trim() === '') end++
  if (start > 0 && end >= lines.length) {
    while (start > 0 && lines[start - 1].trim() === '') start--
  }
  lines.splice(start, end - start)
  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n')
  return joined.trim() ? (joined.endsWith('\n') ? joined : `${joined}\n`) : ''
}
