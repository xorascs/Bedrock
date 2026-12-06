// Pure parser/formatter for Obsidian PDF deep-links: #page=3&selection=1,0,2,5&height=400.

export type PdfSelection = [beginIdx: number, beginOff: number, endIdx: number, endOff: number]
export type PdfHash = { page?: number; selection?: PdfSelection; height?: number }

export function parsePdfHash(raw?: string): PdfHash {
  if (!raw) return {}
  const hash = raw.replace(/^#/, '')
  const out: PdfHash = {}
  for (const part of hash.split('&')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const k = part.slice(0, eq).trim().toLowerCase()
    const v = part.slice(eq + 1).trim()
    if (k === 'page') {
      const n = Number(v)
      if (Number.isInteger(n) && n >= 1) out.page = n
    } else if (k === 'height') {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 100) out.height = Math.round(n)
    } else if (k === 'selection') {
      const nums = v.split(',').map(Number)
      if (nums.length === 4 && nums.every((n) => Number.isInteger(n) && n >= 0)) {
        out.selection = nums as PdfSelection
      }
    }
  }
  return out
}

export function formatPdfLink(path: string, page: number, selection?: PdfSelection): string {
  const sel = selection ? `&selection=${selection.join(',')}` : ''
  return `[[${path}#page=${page}${sel}]]`
}

export function formatPdfQuote(path: string, page: number, text: string, selection?: PdfSelection): string {
  const quoted = text.trim().split(/\r?\n/).map((l) => `> ${l}`).join('\n')
  return `${quoted}\n— ${formatPdfLink(path, page, selection)}`
}
