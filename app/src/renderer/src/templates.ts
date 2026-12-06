// Obsidian's template variables ({{title}}, {{date}}, {{time}}, {{date:FORMAT}}) with Moment-style dates.

import { formatDate } from './bases/expr.ts'

/** Moment tokens in the app's language (shared with Bases' date.format()). */
export { formatDate }

export type TemplateSettings = { dateFormat: string; timeFormat: string }

/** Fills {{title}}, {{date}}, {{time}} and their {{date:FORMAT}} / {{time:FORMAT}} forms. */
export function fillTemplate(template: string, title: string, settings: TemplateSettings, now = new Date()): string {
  return template.replace(/\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi, (_m, name: string, format?: string) => {
    const key = name.toLowerCase()
    if (key === 'title') return title
    return formatDate(now, format?.trim() || (key === 'date' ? settings.dateFormat : settings.timeFormat))
  })
}

/** The day a name written in `format` stands for (numeric tokens YYYY YY MM M DD D, [literals]); null if it doesn't match. */
export function parseDateName(name: string, format: string): Date | null {
  // names of months, weekdays, times… can't be read back
  if (/MMM|[^YMD\W\d_]/.test(format.replace(/\[[^\]]*\]/g, ''))) return null
  const parts: string[] = []
  const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = format.replace(/\[([^\]]*)\]|YYYY|YY|MM|M|DD|D|[^YMD[]+/g, (t, lit) => {
    if (lit !== undefined) return escape(lit)
    if (!/^[YMD]/.test(t)) return escape(t)
    parts.push(t)
    return t === 'YYYY' ? '(\\d{4})' : t.length === 2 ? '(\\d{2})' : '(\\d{1,2})'
  })
  const m = new RegExp(`^${re}$`).exec(name)
  if (!m) return null
  let y = new Date().getFullYear(), mo = 1, d = 1
  parts.forEach((t, i) => {
    const n = Number(m[i + 1])
    if (t === 'YYYY') y = n
    else if (t === 'YY') y = 2000 + n
    else if (t[0] === 'M') mo = n
    else d = n
  })
  const date = new Date(y, mo - 1, d)
  return date.getMonth() === mo - 1 && date.getDate() === d ? date : null
}
