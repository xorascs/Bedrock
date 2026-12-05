// Moving a heading's section (the heading and everything up to the next heading of the same or a higher level).
import { headings } from './links.ts'

/** Lines [start, end) of the section of the heading on `line`, or null when there is no heading there. */
export function sectionRange(text: string, line: number): [number, number] | null {
  const all = headings(text)
  const h = all.find((x) => x.line === line)
  if (!h) return null
  const next = all.find((x) => x.line > line && x.level <= h.level)
  return [line, next ? next.line : text.replace(/\n$/, '').split('\n').length]
}

/** The text with the section at line `from` moved before or after the section at line `to`. */
export function moveSection(text: string, from: number, to: number, where: 'before' | 'after'): string {
  const a = sectionRange(text, from)
  const b = sectionRange(text, to)
  if (!a || !b) return text
  const at = where === 'before' ? b[0] : b[1]
  if (at >= a[0] && at <= a[1]) return text // into itself, or where it already is
  const trailing = text.endsWith('\n')
  const lines = (trailing ? text.slice(0, -1) : text).split('\n')
  const moved = lines.splice(a[0], a[1] - a[0])
  lines.splice(at > a[1] ? at - moved.length : at, 0, ...moved)
  return lines.join('\n') + (trailing ? '\n' : '')
}
