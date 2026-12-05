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
