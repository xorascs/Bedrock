// Built-in PDF.js viewer: thumbnails, outline (TOC), annotations sidecar, zoom, 1/2-page view, search, dark-theme adaptation,
// #page=N&selection=a,b,c,d deep-linking, "Copy as quote" and "Copy link to selection".
import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, Columns2, FileText, Highlighter, Link2, Moon, PanelLeft, Quote, Search, Trash2, ZoomIn, ZoomOut } from 'lucide'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Icon } from './Icon'
import { notify } from './notice'
import { deletePdfAnnotation, parsePdfAnnotations, PDF_HIGHLIGHT_COLORS, pdfSidecarPath, upsertPdfAnnotation, type PdfAnnotation, type PdfHighlightColor } from './pdfAnnotations'
import { formatPdfLink, formatPdfQuote, parsePdfHash, type PdfSelection } from './pdfHash'
import { fileUrl, type Vault } from './vault'
import { tx } from './i18n.ts'
import './pdf-viewer.css'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const ADAPT_KEY = 'bedrock.pdf.adaptTheme'
const COLOR_LABELS: Record<PdfHighlightColor, string> = {
  yellow: tx('Жёлтый'),
  green: tx('Зелёный'),
  blue: tx('Синий'),
  pink: tx('Розовый'),
}

type OutlineEntry = { title: string; page: number; depth: number }
type SelectedQuote = { page: number; text: string; selection?: PdfSelection }

export function PdfViewer({ path, sub, embedded, vault, onOpenNote }: { path: string; sub?: string; embedded?: boolean; vault?: Vault; onOpenNote?: (id: string) => void }) {
  const hash = useMemo(() => parsePdfHash(sub), [sub])
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(hash.page ?? 1)
  const [scale, setScale] = useState(embedded ? 1.0 : 1.2)
  const [twoUp, setTwoUp] = useState(false)
  const [adaptTheme, setAdaptTheme] = useState(() => localStorage.getItem(ADAPT_KEY) !== '0')
  const [sideOpen, setSideOpen] = useState(false)
  const [sideTab, setSideTab] = useState<'thumbs' | 'toc' | 'notes'>('thumbs')
  const [outline, setOutline] = useState<OutlineEntry[]>([])
  const [query, setQuery] = useState('')
  const [searchHits, setSearchHits] = useState<number[]>([])
  const [hitIdx, setHitIdx] = useState(0)
  const [quote, setQuote] = useState<SelectedQuote | null>(null)
  const [activeAnnId, setActiveAnnId] = useState<string | null>(null)
  const [annTick, setAnnTick] = useState(0)
  const pagesRef = useRef<HTMLDivElement>(null)
  const url = fileUrl(path) // changes once a phone has downloaded the file
  const sidecarPath = useMemo(() => pdfSidecarPath(path), [path])

  useEffect(() => {
    if (!vault) return
    const unsub = vault.subscribe(() => setAnnTick((t) => t + 1))
    return () => {
      unsub()
    }
  }, [vault])

  const sidecarId = vault?.idByPath(sidecarPath)
  const sidecarText = sidecarId && vault ? vault.text(sidecarId) : ''
  const annotations = useMemo(() => parsePdfAnnotations(sidecarText), [sidecarText, annTick]) // eslint-disable-line react-hooks/exhaustive-deps
  const canAnnotate = !!vault && !vault.client.readOnly

  const saveAnnotation = (ann: PdfAnnotation) => {
    if (!vault) return
    if (vault.client.readOnly) return void notify(tx('Хранилище открыто только для чтения'))
    const existingId = vault.idByPath(sidecarPath)
    const cur = existingId ? vault.text(existingId) : ''
    const next = upsertPdfAnnotation(cur, path, ann)
    if (existingId) {
      vault.replaceText(existingId, next)
    } else {
      const res = vault.createAt(sidecarPath, next)
      if ('error' in res) return void notify(res.error)
    }
    setAnnTick((t) => t + 1)
  }

  const removeAnnotation = (id: string) => {
    if (!vault || vault.client.readOnly) return
    const existingId = vault.idByPath(sidecarPath)
    if (!existingId) return
    vault.replaceText(existingId, deletePdfAnnotation(vault.text(existingId), id))
    if (activeAnnId === id) setActiveAnnId(null)
    setAnnTick((t) => t + 1)
  }

  const addHighlight = (color: PdfHighlightColor) => {
    if (!quote || !canAnnotate) return
    const ann: PdfAnnotation = {
      id: crypto.randomUUID().slice(0, 8),
      page: quote.page,
      color,
      selection: quote.selection,
      quote: quote.text,
      note: '',
      createdAt: Date.now(),
    }
    saveAnnotation(ann)
    window.getSelection()?.removeAllRanges()
    setQuote(null)
    setActiveAnnId(ann.id)
    if (!embedded) {
      setSideOpen(true)
      setSideTab('notes')
    }
    notify(tx('Аннотация сохранена'), 'info')
  }

  useEffect(() => {
    let alive = true
    setError(null)
    setDoc(null)
    const task = pdfjs.getDocument({ url })
    void task.promise
      .then(async (pdf) => {
        if (!alive) return void task.destroy()
        setDoc(pdf)
        setPage(Math.min(pdf.numPages, hash.page ?? 1))
        const rawOutline = await pdf.getOutline()
        if (!alive || !rawOutline?.length) return
        const flat: OutlineEntry[] = []
        const walk = async (items: typeof rawOutline, depth: number) => {
          for (const item of items) {
            let p = 1
            try {
              const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest
              if (Array.isArray(dest) && dest[0]) p = (await pdf.getPageIndex(dest[0])) + 1
            } catch {
              // ignore unresolved outline dest
            }
            flat.push({ title: item.title, page: p, depth })
            if (item.items?.length) await walk(item.items, depth + 1)
          }
        }
        await walk(rawOutline, 0)
        if (alive) setOutline(flat)
      })
      .catch((e) => alive && setError(String(e)))
    return () => {
      alive = false
      void task.destroy()
    }
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll to target page when doc loads or hash.page changes
  const jumpToPage = (n: number) => {
    if (!doc) return
    const clamped = Math.max(1, Math.min(doc.numPages, n))
    setPage(clamped)
    pagesRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useEffect(() => {
    if (doc && hash.page) {
      const clamped = Math.max(1, Math.min(doc.numPages, hash.page))
      setPage(clamped)
      setTimeout(() => pagesRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`)?.scrollIntoView({ block: 'start' }), 80)
    }
  }, [doc, hash.page])

  // Search text across all pages
  useEffect(() => {
    if (!doc || !query.trim()) {
      setSearchHits([])
      setHitIdx(0)
      return
    }
    let alive = true
    const needle = query.trim().toLowerCase()
    void (async () => {
      const hits: number[] = []
      for (let i = 1; i <= doc.numPages; i++) {
        if (!alive) return
        const p = await doc.getPage(i)
        const tc = await p.getTextContent()
        const text = tc.items.map((it) => ('str' in it ? it.str : '')).join(' ').toLowerCase()
        if (text.includes(needle)) hits.push(i)
      }
      if (!alive) return
      setSearchHits(hits)
      setHitIdx(0)
      if (hits.length) jumpToPage(hits[0])
    })()
    return () => {
      alive = false
    }
  }, [doc, query]) // eslint-disable-line react-hooks/exhaustive-deps

  // Track text selection inside PDF text layers to offer "Copy as quote" / "Copy link to selection"
  const captureSelection = () => {
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    if (!sel || !text || !pagesRef.current?.contains(sel.anchorNode)) {
      setQuote(null)
      return
    }
    const anchorEl = (sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement) as HTMLElement | null
    const focusEl = (sel.focusNode?.nodeType === 1 ? sel.focusNode : sel.focusNode?.parentElement) as HTMLElement | null
    const pageWrap = anchorEl?.closest<HTMLElement>('[data-pdf-page]')
    const pageNum = Number(pageWrap?.dataset.pdfPage)
    if (!pageNum) return setQuote(null)
    const aIdx = Number(anchorEl?.closest<HTMLElement>('[data-item-idx]')?.dataset.itemIdx)
    const fIdx = Number(focusEl?.closest<HTMLElement>('[data-item-idx]')?.dataset.itemIdx)
    let selection: PdfSelection | undefined
    if (Number.isInteger(aIdx) && Number.isInteger(fIdx)) {
      const forward = aIdx < fIdx || (aIdx === fIdx && sel.anchorOffset <= sel.focusOffset)
      selection = forward ? [aIdx, sel.anchorOffset, fIdx, sel.focusOffset] : [fIdx, sel.focusOffset, aIdx, sel.anchorOffset]
    }
    setQuote({ page: pageNum, text, selection })
  }

  const toggleAdapt = () => {
    const next = !adaptTheme
    setAdaptTheme(next)
    localStorage.setItem(ADAPT_KEY, next ? '1' : '0')
  }

  const copyPageLink = () => {
    void navigator.clipboard.writeText(formatPdfLink(path, page))
    notify(tx('Ссылка на страницу скопирована'), 'info')
  }

  const pageNumbers = useMemo(() => (doc ? Array.from({ length: doc.numPages }, (_, i) => i + 1) : []), [doc])

  return (
    <div
      className={`pdf-viewer${embedded ? ' is-embedded' : ''}${adaptTheme ? ' adapt-theme' : ''}`}
      style={embedded && hash.height ? { height: `${hash.height}px` } : undefined}
    >
      <div className="pdf-toolbar">
        {!embedded && (
          <button className={sideOpen ? 'is-on' : ''} title={tx('Миниатюры и оглавление')} onClick={() => setSideOpen(!sideOpen)}>
            <Icon icon={PanelLeft} size={14} />
          </button>
        )}
        <button title={tx('Предыдущая страница')} onClick={() => jumpToPage(page - 1)}><Icon icon={ChevronLeft} size={14} /></button>
        <input
          className="pdf-page-input"
          value={page}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isInteger(n) && n >= 1) jumpToPage(n)
          }}
        />
        <span className="muted pdf-meta">/ {doc?.numPages ?? '…'}</span>
        <button title={tx('Следующая страница')} onClick={() => jumpToPage(page + 1)}><Icon icon={ChevronRight} size={14} /></button>
        <span className="spacer" />
        <button title={tx('Уменьшить')} onClick={() => setScale((s) => Math.max(0.5, +(s - 0.15).toFixed(2)))}><Icon icon={ZoomOut} size={14} /></button>
        <span className="muted pdf-meta">{Math.round(scale * 100)}%</span>
        <button title={tx('Увеличить')} onClick={() => setScale((s) => Math.min(3, +(s + 0.15).toFixed(2)))}><Icon icon={ZoomIn} size={14} /></button>
        {!embedded && (
          <button className={twoUp ? 'is-on' : ''} title={twoUp ? tx('Одна страница') : tx('Две страницы')} onClick={() => setTwoUp(!twoUp)}>
            <Icon icon={twoUp ? BookOpen : Columns2} size={14} />
          </button>
        )}
        <button className={adaptTheme ? 'is-on' : ''} title={tx('Подстроить под тему')} onClick={toggleAdapt}>
          <Icon icon={Moon} size={14} />
        </button>
        <button title={tx('Копировать ссылку на страницу')} onClick={copyPageLink}>
          <Icon icon={Link2} size={14} />
        </button>
        {!embedded && vault && (
          <button
            className={sideOpen && sideTab === 'notes' ? 'is-on' : ''}
            title={tx('Аннотации PDF')}
            aria-label={tx('Аннотации PDF')}
            onClick={() => {
              if (sideOpen && sideTab === 'notes') setSideOpen(false)
              else {
                setSideOpen(true)
                setSideTab('notes')
              }
            }}
          >
            <Icon icon={Highlighter} size={14} />
            {annotations.length > 0 && <span className="pdf-meta">{annotations.length}</span>}
          </button>
        )}
        {!embedded && (
          <>
            <Icon icon={Search} size={13} />
            <input
              className="pdf-search-input"
              placeholder={tx('Поиск в PDF…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchHits.length) {
                  const next = (hitIdx + (e.shiftKey ? -1 : 1) + searchHits.length) % searchHits.length
                  setHitIdx(next)
                  jumpToPage(searchHits[next])
                }
              }}
            />
            {query.trim() && <span className="muted pdf-hits">{searchHits.length ? `${hitIdx + 1}/${searchHits.length}` : '0'}</span>}
          </>
        )}
      </div>

      <div className="pdf-body">
        {sideOpen && doc && (
          <div className="pdf-side">
            <div className="pdf-side-tabs">
              <button className={sideTab === 'thumbs' ? 'is-on' : ''} onClick={() => setSideTab('thumbs')}>{tx('Страницы')}</button>
              <button className={sideTab === 'toc' ? 'is-on' : ''} onClick={() => setSideTab('toc')}>{tx('Оглавление')}</button>
              {vault && (
                <button className={sideTab === 'notes' ? 'is-on' : ''} onClick={() => setSideTab('notes')}>
                  {tx('Аннотации')}{annotations.length ? ` (${annotations.length})` : ''}
                </button>
              )}
            </div>
            <div className="pdf-side-list">
              {sideTab === 'thumbs' ? (
                pageNumbers.map((n) => <PdfThumbnail key={n} doc={doc} pageNum={n} active={n === page} onClick={() => jumpToPage(n)} />)
              ) : sideTab === 'toc' ? (
                outline.length ? (
                  outline.map((o, i) => (
                    <button key={i} className="pdf-toc-item" style={{ paddingLeft: 6 + o.depth * 12 }} onClick={() => jumpToPage(o.page)}>
                      {o.title}
                    </button>
                  ))
                ) : (
                  <div className="muted pdf-empty">{tx('Нет оглавления')}</div>
                )
              ) : (
                <div className="pdf-ann-list">
                  {sidecarId && onOpenNote && (
                    <button className="pdf-ann-open-note" onClick={() => onOpenNote(sidecarId)}>
                      <Icon icon={FileText} size={13} /> {tx('Открыть заметку аннотаций')}
                    </button>
                  )}
                  {annotations.length === 0 ? (
                    <div className="muted pdf-empty">{tx('Выделите текст в PDF, чтобы сохранить цветной хайлайт или заметку')}</div>
                  ) : (
                    annotations.map((ann) => (
                      <PdfAnnotationCard
                        key={ann.id}
                        ann={ann}
                        active={activeAnnId === ann.id}
                        readOnly={!canAnnotate}
                        onJump={() => {
                          setActiveAnnId(ann.id)
                          jumpToPage(ann.page)
                        }}
                        onChange={(patch) => saveAnnotation({ ...ann, ...patch })}
                        onDelete={() => removeAnnotation(ann.id)}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <div className={`pdf-pages${twoUp ? ' two-up' : ''}`} ref={pagesRef} onMouseUp={captureSelection}>
          {error && <div className="error">{tx('Не удалось открыть PDF: {0}', error)}</div>}
          {!doc && !error && <div className="muted">{tx('Загрузка PDF…')}</div>}
          {doc &&
            pageNumbers.map((n) => (
              <PdfPageCanvas
                key={n}
                doc={doc}
                pageNum={n}
                scale={scale}
                highlightSelection={hash.page === n ? hash.selection : undefined}
                annotations={annotations.filter((a) => a.page === n)}
                onSelectAnnotation={(id) => {
                  setActiveAnnId(id)
                  if (!embedded) {
                    setSideOpen(true)
                    setSideTab('notes')
                  }
                }}
                searchQuery={query.trim().toLowerCase()}
                onVisible={() => setPage(n)}
              />
            ))}
        </div>

        {quote && (
          <div className="pdf-quote-bar">
            {canAnnotate && (
              <div className="pdf-color-picks" role="group" aria-label={tx('Выделить цветом')}>
                {PDF_HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`pdf-color-dot pdf-dot-${c}`}
                    title={tx('Выделить ({0})', COLOR_LABELS[c])}
                    aria-label={tx('Выделить ({0})', COLOR_LABELS[c])}
                    onClick={() => addHighlight(c)}
                  />
                ))}
              </div>
            )}
            <button
              onClick={() => {
                void navigator.clipboard.writeText(formatPdfQuote(path, quote.page, quote.text, quote.selection))
                notify(tx('Цитата скопирована'), 'info')
                setQuote(null)
              }}
            >
              <Icon icon={Quote} size={13} />
              {tx('Копировать как цитату')}
            </button>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(formatPdfLink(path, quote.page, quote.selection))
                notify(tx('Ссылка на выделение скопирована'), 'info')
                setQuote(null)
              }}
            >
              <Icon icon={Link2} size={13} />
              {tx('Ссылка на выделение')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function PdfPageCanvas({
  doc,
  pageNum,
  scale,
  highlightSelection,
  annotations,
  onSelectAnnotation,
  searchQuery,
  onVisible,
}: {
  doc: pdfjs.PDFDocumentProxy
  pageNum: number
  scale: number
  highlightSelection?: PdfSelection
  annotations: PdfAnnotation[]
  onSelectAnnotation: (id: string) => void
  searchQuery: string
  onVisible: () => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const [rendered, setRendered] = useState(false)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const obs = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1]
        setRendered(last.isIntersecting) // pages far from view drop their bitmap: iOS caps total canvas memory
        if (last.isIntersecting && entries.some((e) => e.intersectionRatio > 0.45)) onVisible()
      },
      { rootMargin: '300px', threshold: [0.01, 0.5] },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!rendered) {
      if (canvasRef.current) canvasRef.current.width = canvasRef.current.height = 0
      textRef.current?.replaceChildren()
      return
    }
    let cancelled = false
    let task: pdfjs.RenderTask | null = null
    void doc.getPage(pageNum).then(async (p) => {
      if (cancelled || !canvasRef.current || !textRef.current) return
      const vp = p.getViewport({ scale })
      const dpr = Math.min(window.devicePixelRatio || 1, 2) // 3x on iPhones triples the bitmap for little visible gain
      const canvas = canvasRef.current
      canvas.width = Math.floor(vp.width * dpr)
      canvas.height = Math.floor(vp.height * dpr)
      canvas.style.width = `${vp.width}px`
      canvas.style.height = `${vp.height}px`
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      task = p.render({ canvasContext: ctx, viewport: vp, canvas })
      await task.promise.catch(() => {})
      if (cancelled || !textRef.current) return

      // Lightweight selectable text overlay with item index tracking for #selection=a,b,c,d
      const tc = await p.getTextContent()
      if (cancelled || !textRef.current) return
      const layer = textRef.current
      layer.style.width = `${vp.width}px`
      layer.style.height = `${vp.height}px`
      layer.replaceChildren()
      tc.items.forEach((item, idx) => {
        if (!('str' in item) || !item.str) return
        const txMat = pdfjs.Util.transform(vp.transform, item.transform)
        const fontHeight = Math.hypot(txMat[2], txMat[3]) || 12
        const span = document.createElement('span')
        span.textContent = item.str
        span.dataset.itemIdx = String(idx)
        span.style.left = `${txMat[4]}px`
        span.style.top = `${txMat[5] - fontHeight}px`
        span.style.fontSize = `${fontHeight}px`
        if (highlightSelection && idx >= highlightSelection[0] && idx <= highlightSelection[2]) {
          span.classList.add('pdf-sel-hit')
        }
        const hitAnn = annotations.find((a) => a.selection && idx >= a.selection[0] && idx <= a.selection[2])
        if (hitAnn) {
          span.classList.add('pdf-ann-hit', `pdf-ann-${hitAnn.color}`)
          span.dataset.annId = hitAnn.id
          if (hitAnn.note) span.title = hitAnn.note
        }
        if (searchQuery && item.str.toLowerCase().includes(searchQuery)) {
          span.classList.add('pdf-search-hit')
        }
        layer.append(span)
      })
    })
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, pageNum, scale, rendered, highlightSelection, annotations, searchQuery])

  return (
    <div className="pdf-page-wrap" ref={wrapRef} data-pdf-page={pageNum} style={{ minWidth: 300 * scale, minHeight: 400 * scale }}>
      <canvas ref={canvasRef} />
      <div
        className="pdf-text-layer"
        ref={textRef}
        onClick={(e) => {
          if (window.getSelection()?.toString()) return
          const id = (e.target as HTMLElement).closest<HTMLElement>('[data-ann-id]')?.dataset.annId
          if (id) onSelectAnnotation(id)
        }}
      />
    </div>
  )
}

function PdfAnnotationCard({
  ann,
  active,
  readOnly,
  onJump,
  onChange,
  onDelete,
}: {
  ann: PdfAnnotation
  active: boolean
  readOnly: boolean
  onJump: () => void
  onChange: (patch: Partial<PdfAnnotation>) => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState(ann.note)
  useEffect(() => setDraft(ann.note), [ann.note])
  const commit = () => {
    if (draft.trim() !== ann.note.trim()) onChange({ note: draft })
  }
  return (
    <div className={`pdf-ann-card pdf-ann-${ann.color}${active ? ' is-active' : ''}`}>
      <div className="pdf-ann-head">
        <button type="button" className="pdf-ann-page" onClick={onJump}>{tx('стр. {0}', ann.page)}</button>
        <span className="spacer" />
        {!readOnly && (
          <>
            <span className="pdf-ann-dots">
              {PDF_HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`pdf-color-dot sm pdf-dot-${c}${ann.color === c ? ' is-on' : ''}`}
                  title={COLOR_LABELS[c]}
                  aria-label={COLOR_LABELS[c]}
                  onClick={() => onChange({ color: c })}
                />
              ))}
            </span>
            <button type="button" className="pdf-ann-del" title={tx('Удалить аннотацию')} aria-label={tx('Удалить аннотацию')} onClick={onDelete}>
              <Icon icon={Trash2} size={12} />
            </button>
          </>
        )}
      </div>
      {ann.quote && <div className="pdf-ann-quote" onClick={onJump}>{ann.quote}</div>}
      {!readOnly ? (
        <textarea
          className="pdf-ann-note"
          rows={2}
          placeholder={tx('Добавить заметку…')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              commit()
            }
          }}
        />
      ) : ann.note ? (
        <div className="pdf-ann-note-ro">{ann.note}</div>
      ) : null}
    </div>
  )
}

function PdfThumbnail({ doc, pageNum, active, onClick }: { doc: pdfjs.PDFDocumentProxy; pageNum: number; active: boolean; onClick: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let cancelled = false
    void doc.getPage(pageNum).then((p) => {
      if (cancelled || !canvasRef.current) return
      const vp = p.getViewport({ scale: 0.22 })
      const c = canvasRef.current
      c.width = vp.width
      c.height = vp.height
      void p.render({ canvasContext: c.getContext('2d')!, viewport: vp, canvas: c }).promise.catch(() => {})
    })
    return () => {
      cancelled = true
    }
  }, [doc, pageNum])
  return (
    <div className={`pdf-thumb${active ? ' is-active' : ''}`} onClick={onClick}>
      <canvas ref={canvasRef} />
      <span className="muted pdf-thumb-num">{pageNum}</span>
    </div>
  )
}
