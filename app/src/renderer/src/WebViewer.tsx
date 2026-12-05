// Built-in browser (<webview>; the main process strips its preload and Node and gives it its own cookie jar).
import type { WebviewTag } from 'electron'
import { ArrowLeft, ArrowRight, ExternalLink, FileDown, RotateCw } from 'lucide'
import TurndownService from 'turndown'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import './settings.css'
import { tx } from './i18n.ts'

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : /^[\w-]+(\.[\w-]+)+/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`)

/** Page HTML → Markdown note text with the source in the properties. */
export function pageToMarkdown(html: string, url: string): string {
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'form', 'nav', 'footer'])
  return `---\nsource: "${url.replace(/"/g, '%22')}"\n---\n\n${turndown.turndown(html)}\n`
}

/** `onSave(title, markdown)` creates the note in the vault (the app decides the folder and opens it). */
export function WebViewer({ url, onSave }: { url: string; onSave: (title: string, markdown: string) => void }) {
  const view = useRef<WebviewTag>(null)
  const [address, setAddress] = useState(url)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const wv = view.current
    if (!wv) return
    const onNavigate = (e: Event) => {
      setAddress((e as unknown as { url: string }).url)
      setNav({ back: wv.canGoBack(), forward: wv.canGoForward() })
    }
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigate)
    return () => {
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigate)
    }
  }, [])

  const go = (e: FormEvent) => {
    e.preventDefault()
    void view.current?.loadURL(withScheme(address.trim()))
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
          <input value={address} onChange={(e) => setAddress(e.target.value)} aria-label={tx("Адрес")} spellCheck={false} />
        </form>
        <button className="icon-btn" title={tx("Сохранить в хранилище")} aria-label={tx("Сохранить в хранилище")} disabled={saving} onClick={() => void save()}><Icon icon={FileDown} /></button>
        <button className="icon-btn" title={tx("Открыть в браузере")} aria-label={tx("Открыть в браузере")} onClick={() => void window.bedrock.openInBrowser(view.current?.getURL() ?? address)}><Icon icon={ExternalLink} /></button>
      </div>
      <webview ref={view as never} src={withScheme(url)} partition="persist:webviewer" />
    </div>
  )
}
