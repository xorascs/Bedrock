/** Parts of `body` between lines matching `sep` (not inside code blocks); empty parts dropped. */
function splitAt(body: string, sep: RegExp): string[] {
  const parts: string[][] = [[]]
  let fence: string | null = null
  for (const line of body.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line)?.[1]
    if (f) fence = fence === f ? null : (fence ?? f)
    if (!fence && sep.test(line)) parts.push([])
    else parts[parts.length - 1].push(line)
  }
  return parts.map((s) => s.join('\n').trim()).filter(Boolean)
}

/** Slides of a note body: split at lines that are exactly "---" (not inside code blocks); empty slides dropped. */
export function splitSlides(body: string): string[] {
  const out = splitAt(body, /^---\s*$/)
  return out.length ? out : ['']
}

/** One slide: column `h`, row `v` (vertical slides after "--"), its Markdown and speaker notes (after a "note:" line). */
export type Slide = { h: number; v: number; text: string; notes: string }

export function splitDeck(body: string): Slide[] {
  return splitSlides(body).flatMap((column, h) => {
    const rows = splitAt(column, /^--\s*$/)
    return (rows.length ? rows : ['']).map((part, v) => ({ h, v, ...splitNotes(part) }))
  })
}

/** "text / note: / what to say" lines -> text and notes. */
function splitNotes(part: string): { text: string; notes: string } {
  const lines = part.split('\n')
  const at = lines.findIndex((l) => /^note:\s*$/i.test(l))
  return at < 0 ? { text: part, notes: '' } : { text: lines.slice(0, at).join('\n').trim(), notes: lines.slice(at + 1).join('\n').trim() }
}

/** "+ item" list items become fragments (shown one at a time): marked so the rendered <li> can be found. */
export const markFragments = (text: string) => text.replace(/^(\s*)\+\s+/gm, '$1- <span class="slide-fragment"></span>')
