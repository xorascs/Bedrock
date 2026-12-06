// Built-in browser (<webview>; the main process strips its preload and Node and gives it its own cookie jar).
import type { WebviewTag } from 'electron'
import { ArrowLeft, ArrowRight, BookOpenText, Bookmark, ExternalLink, FileDown, RotateCw } from 'lucide'
import TurndownService from 'turndown'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { renderMarkdown } from './markdown'
import './settings.css'
import { tx } from './i18n.ts'

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : /^[\w-]+(\.[\w-]+)+/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`)

/** Page HTML → Markdown note text with the source in the properties. */
export function pageToMarkdown(html: string, url: string): string {
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'form', 'nav', 'footer'])
  return `---\nsource: "${url.replace(/"/g, '%22')}"\n---\n\n${turndown.turndown(html)}\n`
}

/** Page titles by the address a tab was opened with: the tab shows the page's title. */
export const webTitles = new Map<string, string>()

const HISTORY_KEY = 'bedrock.webviewer.history'
const history = (): string[] => JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')
function remember(url: string) {
  if (!/^https?:/.test(url)) return
  localStorage.setItem(HISTORY_KEY, JSON.stringify([url, ...history().filter((u) => u !== url)].slice(0, 200)))
}

/** Reader mode: the page's main text (article / main / body) as Markdown. */
const READABLE = `(() => {
  const root = document.querySelector('article') || document.querySelector('main') || document.querySelector('[role=main]') || document.body
  return root ? root.outerHTML : ''
})()`

/** `onSave(title, markdown)` creates the note in the vault (the app decides the folder and opens it). */
export function WebViewer({ url, onSave, onTitle, onBookmark }: { url: string; onSave: (title: string, markdown: string) => void; onTitle?: () => void; onBookmark?: (url: string, title: string) => void }) {
  const view = useRef<WebviewTag>(null)
  const [address, setAddress] = useState(url)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [saving, setSaving] = useState(false)
  const [reader, setReader] = useState<string | null>(null) // reader mode's HTML

  useEffect(() => {
    const wv = view.current
    if (!wv) return
    const onNavigate = (e: Event) => {
      const to = (e as unknown as { url: string }).url
      setAddress(to)
      setNav({ back: wv.canGoBack(), forward: wv.canGoForward() })
      setReader(null)
      remember(to)
    }
    const onPageTitle = (e: Event) => {
      webTitles.set(url, (e as unknown as { title: string }).title)
      onTitle?.()
    }
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigate)
    wv.addEventListener('page-title-updated', onPageTitle)
    return () => {
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigate)
      wv.removeEventListener('page-title-updated', onPageTitle)
    }
  }, [])

  const go = (e: FormEvent) => {
    e.preventDefault()
    void view.current?.loadURL(withScheme(address.trim()))
  }
  const toggleReader = async () => {
    const wv = view.current
    if (reader !== null || !wv) return setReader(null)
    const html = await wv.executeJavaScript(READABLE)
    if (typeof html !== 'string') return
    const md = pageToMarkdown(html.slice(0, 5_000_000), wv.getURL()).replace(/^---[\s\S]*?---\n/, '')
    setReader(`<h1>${(wv.getTitle() || '').replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</h1>${renderMarkdown(md)}`)
  }
  const save = async () => {
    const wv = view.current
    if (!wv) return
    setSaving(true)
    try {
      const html = await wv.executeJavaScript('document.body ? document.body.outerHTML : ""')
      if (typeof html === 'string') onSave(wv.getTitle() || tx('Веб-страница'), pageToMarkdown(html.slice(0, 5_000_000), wv.getURL()))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="webviewer">
      <div className="webviewer-bar">
        <button className="icon-btn" title={tx("Назад")} aria-label={tx("Назад")} disabled={!nav.back} onClick={() => view.current?.goBack()}><Icon icon={ArrowLeft} /></button>
        <button className="icon-btn" title={tx("Вперёд")} aria-label={tx("Вперёд")} disabled={!nav.forward} onClick={() => view.current?.goForward()}><Icon icon={ArrowRight} /></button>
        <button className="icon-btn" title={tx("Обновить")} aria-label={tx("Обновить")} onClick={() => view.current?.reload()}><Icon icon={RotateCw} /></button>
        <form onSubmit={go}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} aria-label={tx("Адрес")} spellCheck={false} list="webviewer-history" />
          <datalist id="webviewer-history">{history().slice(0, 50).map((u) => <option key={u} value={u} />)}</datalist>
        </form>
        <button className={`icon-btn${reader !== null ? ' is-on' : ''}`} title={tx("Режим чтения")} aria-label={tx("Режим чтения")} onClick={() => void toggleReader()}><Icon icon={BookOpenText} /></button>
        {onBookmark && <button className="icon-btn" title={tx("В закладки")} aria-label={tx("В закладки")} onClick={() => onBookmark(view.current?.getURL() ?? address, view.current?.getTitle() ?? '')}><Icon icon={Bookmark} /></button>}
        <button className="icon-btn" title={tx("Сохранить в хранилище")} aria-label={tx("Сохранить в хранилище")} disabled={saving} onClick={() => void save()}><Icon icon={FileDown} /></button>
        <button className="icon-btn" title={tx("Открыть в браузере")} aria-label={tx("Открыть в браузере")} onClick={() => void window.bedrock.openInBrowser(view.current?.getURL() ?? address)}><Icon icon={ExternalLink} /></button>
      </div>
      {reader !== null && (
        <div
          className="webviewer-reader markdown-body"
          dangerouslySetInnerHTML={{ __html: reader }}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a')
            if (!a) return
            e.preventDefault()
            if (/^https?:/.test(a.href)) void view.current?.loadURL(a.href)
          }}
        />
      )}
      <webview ref={view as never} src={withScheme(url)} partition="persist:webviewer" style={reader !== null ? { display: 'none' } : undefined} />
    </div>
  )
}
