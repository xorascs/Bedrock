// Built-in browser (<webview>; the main process strips its preload and Node and gives it its own cookie jar).
import type { WebviewTag } from 'electron'
import { ArrowLeft, ArrowRight, BookOpenText, Bookmark, ExternalLink, FileDown, Globe, RotateCw } from 'lucide'
import TurndownService from 'turndown'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { renderMarkdown } from './markdown'
import { isNonDesktop } from './mobile'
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

/** Extracts title, description and main readable HTML from raw page HTML (used on Android where <webview> doesn't exist). */
function parseHtmlPreview(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const title = doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() || doc.title.trim()
  const desc =
    doc.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim() ||
    doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
    ''
  const main = doc.querySelector('article') || doc.querySelector('main') || doc.querySelector('[role=main]') || doc.body
  return { title, desc, mainHtml: main?.outerHTML ?? '', bodyHtml: doc.body?.outerHTML ?? '' }
}

/** Android WebViewer: Frost-and-slate preview card + Reader mode (via CapacitorHttp) + Chrome Custom Tabs. */
function MobileWebViewer({ url, onSave, onTitle, onBookmark }: { url: string; onSave: (title: string, markdown: string) => void; onTitle?: () => void; onBookmark?: (url: string, title: string) => void }) {
  const [address, setAddress] = useState(withScheme(url))
  const [current, setCurrent] = useState(withScheme(url))
  const [meta, setMeta] = useState<{ title: string; desc: string; mainHtml: string; bodyHtml: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [reader, setReader] = useState(false)

  const loadPreview = async (target: string) => {
    const clean = withScheme(target.trim())
    setAddress(clean)
    setCurrent(clean)
    setReader(false)
    remember(clean)
    setLoading(true)
    try {
      const res = await window.bedrock.obsidian.request({ url: clean })
      const html = new TextDecoder().decode(res.body).slice(0, 2_000_000)
      const parsed = parseHtmlPreview(html)
      setMeta(parsed)
      if (parsed.title) {
        webTitles.set(url, parsed.title)
        onTitle?.()
      }
    } catch {
      setMeta(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadPreview(url)
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps

  const host = (() => {
    try {
      return new URL(current).hostname.replace(/^www\./, '')
    } catch {
      return current
    }
  })()

  const readerHtml =
    reader && meta?.mainHtml
      ? `<h1>${(meta.title || host).replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</h1>${renderMarkdown(pageToMarkdown(meta.mainHtml, current).replace(/^---[\s\S]*?---\n/, ''))}`
      : null

  return (
    <div className="webviewer">
      <div className="webviewer-bar">
        <button className="icon-btn" title={tx('Обновить')} aria-label={tx('Обновить')} onClick={() => void loadPreview(current)}><Icon icon={RotateCw} /></button>
        <form onSubmit={(e) => (e.preventDefault(), void loadPreview(address))}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} aria-label={tx('Адрес')} spellCheck={false} list="webviewer-history" />
          <datalist id="webviewer-history">{history().slice(0, 50).map((u) => <option key={u} value={u} />)}</datalist>
        </form>
        <button className={`icon-btn${reader ? ' is-on' : ''}`} title={tx('Режим чтения')} aria-label={tx('Режим чтения')} disabled={!meta?.mainHtml} onClick={() => setReader(!reader)}><Icon icon={BookOpenText} /></button>
        {onBookmark && <button className="icon-btn" title={tx('В закладки')} aria-label={tx('В закладки')} onClick={() => onBookmark(current, meta?.title || host)}><Icon icon={Bookmark} /></button>}
        <button className="icon-btn" title={tx('Сохранить в хранилище')} aria-label={tx('Сохранить в хранилище')} disabled={!meta?.bodyHtml} onClick={() => meta && onSave(meta.title || host, pageToMarkdown(meta.bodyHtml, current))}><Icon icon={FileDown} /></button>
        <button className="icon-btn" title={tx('Открыть в браузере')} aria-label={tx('Открыть в браузере')} onClick={() => void window.bedrock.openInBrowser(current)}><Icon icon={ExternalLink} /></button>
      </div>
      {readerHtml ? (
        <div
          className="webviewer-reader markdown-body"
          dangerouslySetInnerHTML={{ __html: readerHtml }}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a')
            if (!a) return
            e.preventDefault()
            if (/^https?:/.test(a.href)) void loadPreview(a.href)
          }}
        />
      ) : (
        <div className="webviewer-mobile">
          <div className="webviewer-mobile-card">
            <span className="webviewer-mobile-icon"><Icon icon={Globe} size={24} /></span>
            <div className="webviewer-mobile-host muted">{host}</div>
            <h2>{loading ? tx('Загрузка предпросмотра…') : (meta?.title || host)}</h2>
            {meta?.desc && <p className="muted">{meta.desc}</p>}
            <div className="webviewer-mobile-url muted">{current}</div>
            <div className="webviewer-mobile-actions">
              <button type="button" className="btn-primary" onClick={() => void window.bedrock.openInBrowser(current)}>
                <Icon icon={ExternalLink} size={16} /> {tx('Открыть в браузере')}
              </button>
              {meta?.mainHtml && (
                <button type="button" onClick={() => setReader(true)}>
                  <Icon icon={BookOpenText} size={16} /> {tx('Режим чтения')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** `onSave(title, markdown)` creates the note in the vault (the app decides the folder and opens it). */
export function WebViewer(props: { url: string; onSave: (title: string, markdown: string) => void; onTitle?: () => void; onBookmark?: (url: string, title: string) => void }) {
  if (isNonDesktop()) return <MobileWebViewer {...props} />
  return <DesktopWebViewer {...props} />
}

function DesktopWebViewer({ url, onSave, onTitle, onBookmark }: { url: string; onSave: (title: string, markdown: string) => void; onTitle?: () => void; onBookmark?: (url: string, title: string) => void }) {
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
