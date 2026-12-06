// Custom Obsidian themes from the vault's .obsidian/themes/<Name>/theme.css, on top of Bedrock's built-in colour schemes.
// obsidian-bridge.css maps the theme's variables onto Bedrock's while body has the class "obsidian-theme".
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getAppearance, subscribeAppearance } from './Appearance'

const api = () => window.bedrock.obsidian
let themesRev = 0
const themeListeners = new Set<() => void>()
const subscribeThemes = (l: () => void) => (themeListeners.add(l), () => void themeListeners.delete(l))
/** Re-reads .obsidian/themes (e.g. after a manual SAF folder import on Android). */
export function refreshObsidianThemes() {
  themesRev++
  for (const l of themeListeners) l()
}

/** Themes installed in .obsidian/themes (folders with a theme.css). */
export async function listObsidianThemes(): Promise<string[]> {
  const names = (await api().list('themes').catch(() => [])) ?? []
  const withCss = await Promise.all(names.map(async (n) => ((await api().read(`themes/${n}/theme.css`).catch(() => null)) !== null ? n : null)))
  return withCss.filter((n): n is string => !!n).sort((a, b) => a.localeCompare(b))
}

export function useObsidianThemes(): string[] {
  const rev = useSyncExternalStore(subscribeThemes, () => themesRev)
  const [list, setList] = useState<string[]>([])
  useEffect(() => void listObsidianThemes().then(setList), [rev])
  return list
}

/** Applies the chosen Obsidian theme (Appearance → cssTheme) and reloads it when its file changes; once per window. */
export function useObsidianTheme(active: boolean) {
  const name = useSyncExternalStore(subscribeAppearance, () => getAppearance().cssTheme)
  const rev = useSyncExternalStore(subscribeThemes, () => themesRev)
  const [version, setVersion] = useState(0)
  useEffect(() => (active ? api().onChanged((rel) => rel === `themes/${name}/theme.css` && setVersion((v) => v + 1)) : undefined), [active, name])
  useEffect(() => {
    if (!active || !name) return
    let style: HTMLStyleElement | null = null
    let cancelled = false
    void api()
      .read(`themes/${name}/theme.css`)
      .catch(() => null)
      .then((css) => {
        if (cancelled || css === null) return
        style = document.createElement('style')
        style.dataset.obsidianTheme = name
        style.textContent = css
        // before the snippets, after Bedrock's own theme: as in Obsidian, snippets win over the theme
        const firstSnippet = document.head.querySelector('style[data-snippet]')
        document.head.insertBefore(style, firstSnippet)
        document.body.classList.add('obsidian-theme')
      })
    return () => {
      cancelled = true
      style?.remove()
      document.body.classList.remove('obsidian-theme')
    }
  }, [active, name, version, rev])
}
