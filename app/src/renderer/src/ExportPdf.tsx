// Export a note to PDF: the note is rendered like the reading view, then the main process prints it in a hidden window.
import { X } from 'lucide'
import { useState } from 'react'
import type { PdfOptions } from '../../preload/index.ts'
import type { AppCtx, Command } from './appContext'
import { absolutizeCss, rewritePdfAnchors } from './pdfOptions'
import { Icon } from './Icon'
import { displayName } from './links'
import { enhance, renderMarkdown } from './markdown'
import { readFrontmatter } from './properties'
import { Scope } from './Settings'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

const KEY = 'bedrock.pdf' // personal: last used options
const DEFAULTS: Required<PdfOptions> = { pageSize: 'A4', landscape: false, margins: 'default', scale: 1, showTitle: true }

function loadOptions(): Required<PdfOptions> {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

/** All stylesheets of the page as text, with url()s made absolute (the print page lives elsewhere). */
function pageCss(): string {
  return [...document.styleSheets]
    .map((sheet) => {
      try {
        return absolutizeCss([...sheet.cssRules].map((r) => r.cssText).join('\n'), sheet.href ?? location.href)
      } catch {
        return '' // a sheet we may not read
      }
    })
    .join('\n')
}

/** Renders the note offscreen (embeds, formulas, diagrams) and returns its HTML with working internal PDF anchors. */
async function renderNote(vault: Vault, id: string, notePath: string): Promise<string> {
  const text = vault.text(id)
  const body = document.createElement('div')
  body.className = 'markdown-body'
  body.dataset.theme = 'light'
  body.style.cssText = 'position: fixed; left: -10000px; top: 0; width: 800px;'
  body.innerHTML = renderMarkdown(text.slice(readFrontmatter(text)?.end ?? 0))
  document.body.append(body)
  try {
    enhance(body, (target) => vault.embedSource(target, id))
    // Mermaid and embedded bases/canvases draw asynchronously.
    for (let i = 0; i < 30 && body.querySelector('.mermaid-diagram:empty'); i++) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 200))
    rewritePdfAnchors(body, notePath)
    return body.innerHTML
  } finally {
    body.remove()
  }
}

export function ExportPdfDialog({ vault, file, onClose }: { vault: Vault; file: { id: string; path: string }; onClose: () => void }) {
  const [o, setO] = useState(loadOptions)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const set = (patch: Partial<PdfOptions>) => {
    const next = { ...o, ...patch }
    setO(next)
    localStorage.setItem(KEY, JSON.stringify(next))
  }
  const run = async () => {
    setBusy(true)
    setMessage('')
    try {
      const saved = await window.bedrock.exportPdf({ html: await renderNote(vault, file.id, file.path), css: pageCss(), title: displayName(file.path), options: o })
      if (saved) onClose()
    } catch (e) {
      setMessage(tx("Не удалось сохранить PDF: {0}", (e as Error).message))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-head">
          <h2>{tx("Экспорт в PDF")}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <label className="setting">
          <span>{tx("Название файла как заголовок ")}<Scope /></span>
          <input type="checkbox" checked={o.showTitle} onChange={(e) => set({ showTitle: e.target.checked })} />
        </label>
        <label className="setting">
          <span>{tx("Размер страницы ")}<Scope /></span>
          <select value={o.pageSize} onChange={(e) => set({ pageSize: e.target.value as PdfOptions['pageSize'] })}>
            {(['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid'] as const).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="setting">
          <span>{tx("Ориентация ")}<Scope /></span>
          <select value={o.landscape ? 'landscape' : 'portrait'} onChange={(e) => set({ landscape: e.target.value === 'landscape' })}>
            <option value="portrait">{tx("Книжная")}</option>
            <option value="landscape">{tx("Альбомная")}</option>
          </select>
        </label>
        <label className="setting">
          <span>{tx("Поля ")}<Scope /></span>
          <select value={o.margins} onChange={(e) => set({ margins: e.target.value as PdfOptions['margins'] })}>
            <option value="default">{tx("Обычные")}</option>
            <option value="small">{tx("Узкие")}</option>
            <option value="none">{tx("Без полей")}</option>
          </select>
        </label>
        <label className="setting">
          <span>{tx("Масштаб: ")}{Math.round(o.scale * 100)}% <Scope /></span>
          <input type="range" min={50} max={200} step={10} value={Math.round(o.scale * 100)} onChange={(e) => set({ scale: Number(e.target.value) / 100 })} />
        </label>
        {message && <p className="error">{message}</p>}
        <button className="btn-primary" disabled={busy} onClick={() => void run()}>{busy ? tx('Сохранение…') : tx('Экспортировать в PDF')}</button>
      </div>
    </div>
  )
}

/** «Экспорт в PDF» for the active note. */
export function exportPdfCommand(ctx: AppCtx): Command {
  return {
    id: 'export-pdf',
    label: tx('Экспорт в PDF'),
    run: () => {
      const file = ctx.activeFile
      if (!file || !file.path.endsWith('.md')) return
      ctx.showModal((close) => <ExportPdfDialog vault={ctx.vault} file={file} onClose={close} />)
    },
  }
}
