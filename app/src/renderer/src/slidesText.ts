/** Slides of a note body: split at lines that are exactly "---" (not inside code blocks); empty slides dropped. */
export function splitSlides(body: string): string[] {
  const slides: string[][] = [[]]
  let fence: string | null = null
  for (const line of body.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line)?.[1]
    if (f) fence = fence === f ? null : (fence ?? f)
    if (!fence && /^---\s*$/.test(line)) slides.push([])
    else slides[slides.length - 1].push(line)
  }
  const out = slides.map((s) => s.join('\n').trim()).filter(Boolean)
  return out.length ? out : ['']
}
