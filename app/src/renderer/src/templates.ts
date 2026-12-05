// Moment-style dates and Obsidian's template variables ({{title}}, {{date}}, {{time}}, {{date:FORMAT}}).

const LOCALE = 'ru'
const two = (n: number) => String(n).padStart(2, '0')

/** Formats with Moment tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm m ss s A a; [text] is literal. */
export function formatDate(date: Date, format: string): string {
  const name = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, options).format(date)
  const tokens: Record<string, () => string> = {
    YYYY: () => String(date.getFullYear()),
    YY: () => String(date.getFullYear()).slice(-2),
    MMMM: () => new Intl.DateTimeFormat(LOCALE, { month: 'long', day: 'numeric' }).formatToParts(date).find((p) => p.type === 'month')!.value,
    MMM: () => name({ month: 'short' }).replace('.', ''),
    MM: () => two(date.getMonth() + 1),
    M: () => String(date.getMonth() + 1),
    DD: () => two(date.getDate()),
    D: () => String(date.getDate()),
    dddd: () => name({ weekday: 'long' }),
    ddd: () => name({ weekday: 'short' }),
    HH: () => two(date.getHours()),
    H: () => String(date.getHours()),
    hh: () => two(date.getHours() % 12 || 12),
    h: () => String(date.getHours() % 12 || 12),
    mm: () => two(date.getMinutes()),
    m: () => String(date.getMinutes()),
    ss: () => two(date.getSeconds()),
    s: () => String(date.getSeconds()),
    A: () => (date.getHours() < 12 ? 'AM' : 'PM'),
    a: () => (date.getHours() < 12 ? 'am' : 'pm'),
  }
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|s|A|a/g, (token, literal) =>
    literal !== undefined ? literal : tokens[token](),
  )
}

export type TemplateSettings = { dateFormat: string; timeFormat: string }

/** Fills {{title}}, {{date}}, {{time}} and their {{date:FORMAT}} / {{time:FORMAT}} forms. */
export function fillTemplate(template: string, title: string, settings: TemplateSettings, now = new Date()): string {
  return template.replace(/\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi, (_m, name: string, format?: string) => {
    const key = name.toLowerCase()
    if (key === 'title') return title
    return formatDate(now, format?.trim() || (key === 'date' ? settings.dateFormat : settings.timeFormat))
  })
}
