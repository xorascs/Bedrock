import { tx } from './i18n.ts'
// Pure helpers for Obsidian syntax extras: coloured highlights (==🔴text==) and media embeds (![](youtube…)).

/** Emoji that colour a highlight when it starts with one (Obsidian 1.14), with the class suffix and a Russian name. */
export const HIGHLIGHT_COLORS: { emoji: string; color: string; label: string }[] = [
  { emoji: '🔴', color: 'red', label: tx('Красный') },
  { emoji: '🟠', color: 'orange', label: tx('Оранжевый') },
  { emoji: '🟡', color: 'yellow', label: tx('Жёлтый') },
  { emoji: '🟢', color: 'green', label: tx('Зелёный') },
  { emoji: '🔵', color: 'blue', label: tx('Синий') },
  { emoji: '🟣', color: 'purple', label: tx('Фиолетовый') },
]

/** The colour a highlight's text starts with, or null. */
export function highlightColor(text: string): { emoji: string; color: string } | null {
  return HIGHLIGHT_COLORS.find((c) => text.startsWith(c.emoji)) ?? null
}

/** `before` (the line up to the cursor) ends with "==": true when that opens a highlight rather than closes one. */
export function isOpeningHighlight(before: string): boolean {
  if (!before.endsWith('==') || before.endsWith('===')) return false
  return (before.match(/==/g)?.length ?? 0) % 2 === 1
}

/** Rendered HTML: <mark>🔴text</mark> -> <mark class="hl-red">text</mark>. */
export function colorHighlights(html: string): string {
  return html.replace(/<mark>(🔴|🟠|🟡|🟢|🔵|🟣)\s?/gu, (_m, emoji: string) => `<mark class="hl-${highlightColor(emoji)!.color}">`)
}

/** ![](url) of a YouTube/Vimeo video or a tweet: the URL of the player to frame instead of an image. */
export function embedFrameUrl(src: string): { url: string; kind: 'video' | 'tweet' } | null {
  let u: URL
  try {
    u = new URL(src)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.replace(/^(www\.|m\.)/, '')
  let id: string | null = null
  if (host === 'youtu.be') id = u.pathname.slice(1)
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(?:embed|shorts|live)\/([^/]+)/.exec(u.pathname)?.[1] ?? null)
  }
  if (id && /^[\w-]{6,}$/.test(id)) {
    const start = parseSeconds(u.searchParams.get('t') ?? u.searchParams.get('start'))
    return { url: `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ''}`, kind: 'video' }
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const v = /\/(\d+)(?:\/|$)/.exec(u.pathname)?.[1]
    if (v) return { url: `https://player.vimeo.com/video/${v}`, kind: 'video' }
  }
  if (host === 'twitter.com' || host === 'x.com') {
    const t = /^\/[^/]+\/status(?:es)?\/(\d+)/.exec(u.pathname)?.[1]
    if (t) return { url: `https://platform.twitter.com/embed/Tweet.html?id=${t}`, kind: 'tweet' }
  }
  return null
}

/** Default base font size for Mermaid diagrams (larger than Mermaid's 16px stock default). */
export const MERMAID_FONT_SIZE = '18px'

const wideMermaidDiagrams = new Set<string>()

/** Whether a Mermaid diagram is currently expanded to full pane width (persists across Live Preview re-mounts). */
export const isWideMermaid = (source: string) => wideMermaidDiagrams.has(source.trim())

/** Toggles full-width state for a Mermaid diagram source and returns the new state. */
export function toggleWideMermaid(source: string): boolean {
  const key = source.trim()
  if (wideMermaidDiagrams.delete(key)) return false
  wideMermaidDiagrams.add(key)
  return true
}

/** "90", "1m30s", "1h2m3s" -> seconds. */
function parseSeconds(t: string | null): number {
  if (!t) return 0
  if (/^\d+s?$/.test(t)) return Number.parseInt(t, 10)
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t)
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0
}
