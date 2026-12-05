// LaTeX formulas: $inline$ and $$display$$ (Obsidian uses MathJax; KaTeX renders the same syntax synchronously).
import katex from 'katex'

/**
 * A formula starting at `pos` ('$'): where its closing delimiter ends, or null when this '$' is just a dollar sign.
 * Like Obsidian/Pandoc: no space right inside $…$, and the closing $ is not followed by a digit ("$5 and $10").
 */
export function findInlineMath(src: string, pos: number, end = src.length): { to: number; tex: string; display: boolean } | null {
  if (src[pos] !== '$') return null
  const display = src[pos + 1] === '$'
  const open = display ? 2 : 1
  const delim = display ? '$$' : '$'
  if (!display && (pos + 1 >= end || /\s/.test(src[pos + 1]))) return null
  let close = pos + open
  for (;;) {
    close = src.indexOf(delim, close)
    if (close < 0 || close >= end) return null
    if (src[close - 1] !== '\\') break
    close++
  }
  const tex = src.slice(pos + open, close)
  if (!tex.trim() || tex.includes('\n\n')) return null
  if (!display && (/\s$/.test(tex) || /\d/.test(src[close + 1] ?? ''))) return null
  return { to: close + open, tex, display }
}

/** HTML for a formula; a TeX error shows the source in red instead of breaking the note. */
export function renderMath(tex: string, display: boolean): string {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml', strict: false })
}
