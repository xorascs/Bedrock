// Pure helpers for PDF export (tested).

/** Makes url(...) in a stylesheet absolute against `base`, so fonts and images load from the hidden print page. */
export function absolutizeCss(css: string, base: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, quote: string, url: string) => {
    if (/^(data:|[a-z][a-z0-9+.-]*:|#)/i.test(url)) return whole
    try {
      return `url(${quote}${new URL(url, base).href}${quote})`
    } catch {
      return whole
    }
  })
}

const normHeading = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/** URL-safe slug for a heading (keeps Unicode letters/digits for Cyrillic etc.). */
export function headingSlug(text: string): string {
  return normHeading(text).replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]+/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'section'
}

function lastTextNode(el: HTMLElement): Text | null {
  for (let n = el.lastChild; n; n = n.previousSibling) {
    if (n.nodeType === 3 && n.textContent && n.textContent.trim()) return n as Text
    if (n.nodeType === 1) {
      const tag = (n as HTMLElement).tagName
      if (tag === 'UL' || tag === 'OL' || tag === 'BLOCKQUOTE') continue
      const inner = lastTextNode(n as HTMLElement)
      if (inner) return inner
    }
  }
  return null
}

/**
 * Adds deterministic HTML `id`s to headings (`h1`–`h6`) and Obsidian block IDs (`^id`) and rewrites same-note
 * wikilinks (`[[#Heading]]`, `[[Note#H1#H2]]`, `[[#^block]]`) and `#anchor` links into `<a href="#id">` so
 * Chromium's `printToPDF` emits working internal PDF links.
 */
export function rewritePdfAnchors(root: HTMLElement, notePath: string): void {
  const usedIds = new Set<string>()
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[id]'))) {
    if (el.id) usedIds.add(el.id)
  }
  const uniqueId = (base: string) => {
    let id = base
    for (let i = 2; usedIds.has(id); i++) id = `${base}-${i}`
    usedIds.add(id)
    return id
  }

  const byKey = new Map<string, string>()
  const register = (key: string, id: string) => {
    if (key && !byKey.has(key)) byKey.set(key, id)
  }

  // 1. Index headings (both flat name/slug and hierarchical H1#H2 paths)
  const stack: { level: number; text: string }[] = []
  for (const h of Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))) {
    const text = (h.textContent ?? '').replace(/\s+\^[a-zA-Z0-9-]+\s*$/, '').trim()
    if (!text) continue
    const level = Number(h.tagName[1])
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    stack.push({ level, text: normHeading(text) })
    const slug = headingSlug(text)
    const id = h.id || uniqueId(`pdf-${slug}`)
    h.id = id
    register(normHeading(text), id)
    register(slug, id)
    register(stack.map((s) => s.text).join('#'), id)
  }

  // 2. Index & strip trailing Obsidian block IDs (` ^my-block`)
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('p, li, blockquote, pre, table, h1, h2, h3, h4, h5, h6'))) {
    const tn = lastTextNode(el)
    if (!tn || !tn.textContent) continue
    const m = /(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/.exec(tn.textContent)
    if (!m) continue
    const blockId = m[1]
    tn.textContent = tn.textContent.slice(0, m.index)
    const anchorId = uniqueId(`pdf-block-${blockId.toLowerCase()}`)
    if (!el.id) {
      el.id = anchorId
    } else {
      const span = root.ownerDocument.createElement('span')
      span.id = anchorId
      el.prepend(span)
    }
    register(`^${blockId.toLowerCase()}`, anchorId)
  }

  const resolveAnchor = (rawSub: string): string | undefined => {
    const sub = rawSub.trim()
    if (!sub) return undefined
    if (sub.startsWith('^')) return byKey.get(sub.toLowerCase())
    const parts = sub.split('#').map(normHeading).filter(Boolean)
    if (parts.length > 1) {
      const hier = byKey.get(parts.join('#'))
      if (hier) return hier
    }
    const flat = normHeading(sub)
    return byKey.get(flat) ?? byKey.get(headingSlug(sub))
  }

  const noteFull = notePath.replace(/\.md$/i, '').toLowerCase()
  const noteBase = noteFull.split('/').pop() ?? noteFull

  // 3. Rewrite same-note wikilinks (<a class="internal-link" data-target="...">)
  for (const a of Array.from(root.querySelectorAll<HTMLAnchorElement>('a.internal-link[data-target]'))) {
    const raw = a.getAttribute('data-target') ?? ''
    const hashIdx = raw.indexOf('#')
    if (hashIdx < 0) continue
    const filePart = raw.slice(0, hashIdx).trim().replace(/\.md$/i, '').toLowerCase()
    const subPart = raw.slice(hashIdx + 1).trim()
    if (filePart && filePart !== noteBase && filePart !== noteFull) continue
    const targetId = resolveAnchor(subPart)
    if (targetId) a.setAttribute('href', `#${targetId}`)
  }

  // 4. Rewrite standard Markdown #anchor links (preserving footnotes like #fn1 / #fnref1)
  for (const a of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href^="#"]'))) {
    const rawHash = a.getAttribute('href')!.slice(1)
    if (!rawHash || usedIds.has(rawHash)) continue
    let decoded = rawHash
    try {
      decoded = decodeURIComponent(rawHash)
    } catch {}
    if (usedIds.has(decoded)) continue
    const targetId = resolveAnchor(decoded)
    if (targetId) a.setAttribute('href', `#${targetId}`)
  }
}
