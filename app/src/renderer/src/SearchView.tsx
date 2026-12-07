// The search panel (Ctrl+Shift+F): Obsidian's query syntax over notes and canvas cards, with recent queries, sorting,
// an explanation of the query, collapsing, more context and copying results. Also ```query blocks and "search selection".
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpDown, Bookmark, CaseSensitive, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleHelp, Copy, Replace, RotateCcw, TextQuote, X } from 'lucide'
import type { AppCtx, Command } from './appContext'
import { confirmDialog } from './ConfirmDialog'
import { showContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { displayName } from './links'
import { renderSnippetInto, type SnippetHighlight } from './markdown'
import { notify } from './notice'
import { ensurePdfIndex, getIndexedPdf, onPdfIndexChange, pdfIndexProgress, pdfPageForLine } from './pdfIndex'
import { parseQuery, SORT_LABELS, sortResults, type SearchNote, type SortMode } from './search'
import { applyReplaceLine, diffLineSegments, planReplaceInText, type ReplacePlan } from './searchReplace'
import { docKind, mediaKind, type Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

const RECENT_KEY = 'bedrock.search.recent'
const SORT_KEY = 'bedrock.search.sort'
const CASE_KEY = 'bedrock.search.matchCase'
const MAX_SNIPPETS = 5

type UndoBatch = { label: string; entries: { id: string; before: string }[] }

let pendingReplaceOpen = false
const replaceEvents = new EventTarget()
export function requestSearchReplace() {
  pendingReplaceOpen = true
  replaceEvents.dispatchEvent(new Event('open-replace'))
}

/** Everything search looks at: notes, canvases (cards, labels, properties & tags), bases (YAML) and indexed PDFs, minus excluded files. */
export function searchDocs(vault: Vault): SearchNote[] {
  const canvases: SearchNote[] = vault.canvasesWithMeta().map((c) => ({ id: c.id, path: c.path, text: c.text, tags: c.tags, props: c.props }))
  const bases: SearchNote[] = vault
    .allFiles()
    .filter((f) => docKind(f.path) === 'base')
    .map((f) => ({ id: f.id, path: f.path, text: vault.text(f.id), tags: [], props: {} }))
  const pdfs: SearchNote[] = []
  for (const f of vault.allFiles()) {
    if (!f.hash || mediaKind(f.path) !== 'pdf') continue
    const indexed = getIndexedPdf(f.hash)
    if (indexed) pdfs.push({ id: f.id, path: f.path, text: indexed.text, tags: [], props: {} })
  }
  return [...vault.notesWithText(), ...canvases, ...bases, ...pdfs].filter((n) => !vault.isExcluded(n.path))
}

type Result = SearchNote & { score: number; hits: number[] }

export function runSearch(vault: Vault, query: string, matchCase = false): Result[] {
  const q = parseQuery(query, matchCase)
  if (!q) return []
  return searchDocs(vault)
    .filter(q.test)
    .map((n) => ({ ...n, score: q.score(n), hits: n.text.split('\n').flatMap((l, i) => (q.hit(l) ? [i] : [])) }))
}

/** Line ranges [from, to] around the first hits, overlapping ones merged. */
function snippets(hits: number[], context: number, total: number): [number, number][] {
  const out: [number, number][] = []
  for (const i of hits.slice(0, MAX_SNIPPETS)) {
    const from = Math.max(0, i - context)
    const to = Math.min(total - 1, i + context)
    const last = out.at(-1)
    if (last && from <= last[1] + 1) last[1] = to
    else out.push([from, to])
  }
  return out
}

const linkName = (path: string) => (path.endsWith('.md') ? displayName(path) : path.split('/').pop()!)

function loadRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
  } catch {
    return []
  }
}

/** Compact rendered Markdown snippet (shared by SearchView, Backlinks and OutgoingLinks). */
export function MarkdownSnippet({ text, highlight }: { text: string; highlight?: SnippetHighlight }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) renderSnippetInto(ref.current, text, highlight)
  }, [text, highlight])
  return <div className="snippet-md" ref={ref} />
}

type Props = { vault: Vault; query: string; setQuery: (q: string) => void; onOpen: (id: string, line?: number, inNewTab?: boolean, sub?: string) => void }

/** Drop-in replacement for Panels.tsx's SearchPanel (same props; `onOpen` also gets inNewTab on Ctrl-click). */
export function SearchView({ vault, query, setQuery, onOpen }: Props) {
  const [matchCase, setMatchCase] = useState(() => localStorage.getItem(CASE_KEY) === '1')
  const [sort, setSort] = useState<SortMode>(() => (localStorage.getItem(SORT_KEY) as SortMode) in SORT_LABELS ? (localStorage.getItem(SORT_KEY) as SortMode) : 'relevance')
  const [explain, setExplain] = useState(false)
  const [moreContext, setMoreContext] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [allCollapsed, setAllCollapsed] = useState(false)
  const [recent, setRecent] = useState(loadRecent)
  const [stats, setStats] = useState<Record<string, { ctime: number; mtime: number }>>({})
  const [pdfTick, setPdfTick] = useState(0)
  const [replaceOpen, setReplaceOpen] = useState(() => {
    if (!pendingReplaceOpen) return false
    pendingReplaceOpen = false
    return true
  })
  const [replaceWith, setReplaceWith] = useState('')
  const [undoStack, setUndoStack] = useState<UndoBatch[]>([])
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const timeSort = sort !== 'relevance' && !sort.startsWith('name')
  const canReplace = !vault.client.readOnly

  useEffect(() => {
    const onReq = () => {
      pendingReplaceOpen = false
      setReplaceOpen(true)
      setTimeout(() => replaceInputRef.current?.focus(), 0)
    }
    replaceEvents.addEventListener('open-replace', onReq)
    return () => replaceEvents.removeEventListener('open-replace', onReq)
  }, [])
  useEffect(() => onPdfIndexChange(() => setPdfTick((t) => t + 1)), [])
  useEffect(() => {
    if (query.trim()) ensurePdfIndex(vault)
  }, [vault, vault.version, query])

  useEffect(() => {
    localStorage.setItem(CASE_KEY, matchCase ? '1' : '0')
    localStorage.setItem(SORT_KEY, sort)
  }, [matchCase, sort])
  useEffect(() => {
    if (timeSort) void window.bedrock.stats().then(setStats)
  }, [timeSort, vault.version])

  const parsed = useMemo(() => parseQuery(query, matchCase), [query, matchCase])
  const results = useMemo(
    () => sortResults(runSearch(vault, query, matchCase), sort, stats),
    [vault, vault.version, query, matchCase, sort, stats, pdfTick], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const pdfProg = pdfIndexProgress()
  const replacePatterns = parsed?.replacePatterns ?? []

  /** Per-file replacement plan (editable .md and .base files only; skips .canvas JSON and binary .pdf). */
  const replacePlans = useMemo(() => {
    const map = new Map<string, ReplacePlan>()
    if (!replaceOpen || !replacePatterns.length) return map
    for (const r of results) {
      const k = docKind(r.path)
      if (k !== 'note' && k !== 'base') continue
      const plan = planReplaceInText(r.text, replacePatterns, replaceWith)
      if (plan.matches.length && plan.nextText !== r.text) map.set(r.id, plan)
    }
    return map
  }, [replaceOpen, replacePatterns, results, replaceWith])

  const totalReplaceMatches = useMemo(() => {
    let n = 0
    for (const p of replacePlans.values()) n += p.matches.length
    return n
  }, [replacePlans])

  const commitReplace = (edits: { id: string; before: string; after: string }[], label: string) => {
    if (!canReplace || !edits.length) return
    for (const e of edits) vault.replaceText(e.id, e.after)
    setUndoStack((prev) => [{ label, entries: edits.map((e) => ({ id: e.id, before: e.before })) }, ...prev].slice(0, 10))
    notify(label, 'info')
  }

  const replaceAll = async () => {
    if (!canReplace || !replacePlans.size) return
    const filesCount = replacePlans.size
    const matchesCount = totalReplaceMatches
    if (filesCount > 1 || matchesCount > 5) {
      const ok = await confirmDialog({
        title: tx('Заменить по всему хранилищу?'),
        message: tx('Заменить {0} совпадений в {1} файлах на «{2}»?', matchesCount, filesCount, replaceWith),
        confirmLabel: tx('Заменить все'),
      })
      if (!ok) return
    }
    const edits: { id: string; before: string; after: string }[] = []
    for (const [id, plan] of replacePlans) {
      const before = vault.text(id)
      if (plan.nextText !== before) edits.push({ id, before, after: plan.nextText })
    }
    commitReplace(edits, tx('Заменено {0} в {1} файлах', matchesCount, edits.length))
  }

  const replaceInFile = (id: string) => {
    const plan = replacePlans.get(id)
    if (!canReplace || !plan) return
    const before = vault.text(id)
    if (plan.nextText === before) return
    commitReplace([{ id, before, after: plan.nextText }], tx('Заменено {0} в 1 файле', plan.matches.length))
  }

  const replaceOnLine = (id: string, line: number) => {
    const plan = replacePlans.get(id)
    if (!canReplace || !plan) return
    const before = vault.text(id)
    const after = applyReplaceLine(before, plan.matches, line)
    if (after === before) return
    const count = plan.matches.filter((m) => m.line === line).length
    commitReplace([{ id, before, after }], tx('Заменено {0} на строке', count))
  }

  const undoLastReplace = () => {
    if (!canReplace || !undoStack.length) return
    const [top, ...rest] = undoStack
    let restored = 0
    for (const entry of top.entries) {
      if (!vault.entry(entry.id)) continue
      vault.replaceText(entry.id, entry.before)
      restored++
    }
    setUndoStack(rest)
    notify(tx('Отменена замена в {0} файлах', restored), 'info')
  }

  const remember = () => {
    const q = query.trim()
    if (!q) return
    const next = [q, ...recent.filter((r) => r !== q)].slice(0, 10)
    setRecent(next)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  }
  const forget = (q: string | null) => {
    const next = q === null ? [] : recent.filter((r) => r !== q)
    setRecent(next)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  }
  const open = (e: React.MouseEvent, id: string, line?: number, sub?: string) => {
    remember()
    onOpen(id, line, e.ctrlKey || e.metaKey || undefined, sub)
  }
  const isCollapsed = (id: string) => allCollapsed !== collapsed.has(id) // a click flips one result against the global state
  const toggle = (id: string) => {
    const next = new Set(collapsed)
    if (!next.delete(id)) next.add(id)
    setCollapsed(next)
  }
  const context = moreContext ? 2 : 0

  const copy = () => {
    const md = results.map((r) => {
      const lines = r.text.split('\n')
      const items = r.path.endsWith('.md') ? snippets(r.hits, context, lines.length).map(([a, b]) => `  - ${lines.slice(a, b + 1).join(' ').trim()}`) : []
      return [`- [[${linkName(r.path)}]]`, ...items].join('\n')
    })
    void navigator.clipboard.writeText(md.join('\n'))
  }

  const bookmarked = vault.isBookmarked({ kind: 'search', query })
  return (
    <div className="panel">
      <input
        className="panel-search"
        autoFocus
        placeholder={tx('Поиск: слова, "фраза", -исключить, OR, ( ), tag:, path:, file:, line:, block:, section:, task-todo:, [свойство:<5], /regex/')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && remember()}
      />
      <div className="search-tools">
        {canReplace && (
          <button
            className={`icon-btn${replaceOpen ? ' is-on' : ''}`}
            title={tx('Поиск и замена по всему хранилищу (Ctrl+Shift+H)')}
            aria-label={tx('Поиск и замена')}
            aria-pressed={replaceOpen}
            onClick={() => {
              const next = !replaceOpen
              setReplaceOpen(next)
              if (next) setTimeout(() => replaceInputRef.current?.focus(), 0)
            }}
          >
            <Icon icon={Replace} size={15} />
          </button>
        )}
        <button className={`icon-btn${matchCase ? ' is-on' : ''}`} title={tx("Учитывать регистр")} aria-label={tx("Учитывать регистр")} aria-pressed={matchCase} onClick={() => setMatchCase(!matchCase)}>
          <Icon icon={CaseSensitive} size={15} />
        </button>
        <button className={`icon-btn${explain ? ' is-on' : ''}`} title={tx("Объяснить запрос")} aria-label={tx("Объяснить запрос")} aria-pressed={explain} onClick={() => setExplain(!explain)}>
          <Icon icon={CircleHelp} size={15} />
        </button>
        <button
          className="icon-btn"
          title={tx("Сортировка: {0}", SORT_LABELS[sort])}
          aria-label={tx("Сортировка")}
          onClick={(e) => showContextMenu(e, (Object.keys(SORT_LABELS) as SortMode[]).map((m) => ({ label: (m === sort ? '✓ ' : '') + SORT_LABELS[m], run: () => setSort(m) })))}
        >
          <Icon icon={ArrowUpDown} size={15} />
        </button>
        <button
          className={`icon-btn${allCollapsed ? ' is-on' : ''}`}
          title={allCollapsed ? tx('Развернуть результаты') : tx('Свернуть результаты')}
          aria-label={tx("Свернуть результаты")}
          onClick={() => (setAllCollapsed(!allCollapsed), setCollapsed(new Set()))}
        >
          <Icon icon={allCollapsed ? ChevronsUpDown : ChevronsDownUp} size={15} />
        </button>
        <button className={`icon-btn${moreContext ? ' is-on' : ''}`} title={tx("Больше контекста")} aria-label={tx("Больше контекста")} aria-pressed={moreContext} onClick={() => setMoreContext(!moreContext)}>
          <Icon icon={TextQuote} size={15} />
        </button>
        <span className="spacer" />
        {query.trim() && (
          <>
            <button className="icon-btn" title={tx("Копировать результаты (Markdown)")} aria-label={tx("Копировать результаты")} onClick={copy}>
              <Icon icon={Copy} size={15} />
            </button>
            <button
              className={`icon-btn${bookmarked ? ' is-on' : ''}`}
              title={bookmarked ? tx('Убрать поиск из закладок') : tx('Сохранить поиск в закладки')}
              aria-label={tx("Закладка на поиск")}
              onClick={() => vault.toggleBookmark({ kind: 'search', query })}
            >
              <Icon icon={Bookmark} size={15} />
            </button>
          </>
        )}
      </div>
      {explain && parsed && <div className="search-explain">{parsed.explain.join('\n')}</div>}

      {replaceOpen && canReplace && (
        <div className="search-replace-bar">
          <input
            ref={replaceInputRef}
            className="panel-search search-replace-input"
            placeholder={tx('Заменить на… (для /regex/ работают $1, $&)')}
            value={replaceWith}
            onChange={(e) => setReplaceWith(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void replaceAll()
              }
            }}
          />
          <div className="search-replace-actions">
            <button type="button" className="btn-primary search-replace-all" disabled={!replacePlans.size} onClick={() => void replaceAll()}>
              {replacePlans.size ? tx('Заменить все ({0} в {1})', totalReplaceMatches, replacePlans.size) : tx('Заменить все')}
            </button>
          </div>
          {query.trim() && !replacePatterns.length && (
            <div className="muted search-replace-hint">{tx('Добавьте слово, "фразу" или /regex/ для замены (path:, tag:, [свойство] фильтруют область)')}</div>
          )}
        </div>
      )}

      {undoStack.length > 0 && canReplace && (
        <div className="search-undo-bar">
          <span className="muted">{undoStack[0].label}</span>
          <button type="button" className="search-undo-btn" onClick={undoLastReplace}>
            <Icon icon={RotateCcw} size={13} /> {tx('Отменить')}
          </button>
        </div>
      )}

      {!query.trim() && recent.length > 0 && (
        <>
          <div className="search-recent-head">
            <span>{tx("Недавние запросы")}</span>
            <button onClick={() => forget(null)}>{tx("Очистить")}</button>
          </div>
          {recent.map((r) => (
            <div key={r} className="tree-row" onClick={() => setQuery(r)}>
              <span className="name">{r}</span>
              <button className="row-action" title={tx("Убрать")} aria-label={tx("Убрать из недавних")} onClick={(e) => (e.stopPropagation(), forget(r))}>
                <Icon icon={X} size={14} />
              </button>
            </div>
          ))}
        </>
      )}

      {query.trim() && (
        <div className="panel-count">
          {tx("Найдено: ")}{results.length}
          {pdfProg.busy && <span className="muted"> · {tx('Индексация PDF ({0}/{1})…', pdfProg.indexed, pdfProg.total)}</span>}
        </div>
      )}
      {results.map((r) => {
        const closed = isCollapsed(r.id)
        const lines = r.text.split('\n')
        const isNote = r.path.endsWith('.md')
        const isPdf = mediaKind(r.path) === 'pdf'
        const pdfHash = isPdf ? vault.entry(r.id)?.hash : undefined
        const filePlan = replaceOpen ? replacePlans.get(r.id) : undefined
        return (
          <div key={r.id} className="result">
            <div className="result-head">
              <span className={`result-toggle${closed ? '' : ' open'}`} onClick={() => toggle(r.id)} aria-label={closed ? tx('Развернуть') : tx('Свернуть')}>
                <Icon icon={ChevronRight} size={14} />
              </span>
              <div className="result-title" title={r.path} onClick={(e) => open(e, r.id)}>{r.path.replace(/\.md$/, '')}</div>
              {filePlan && (
                <button
                  type="button"
                  className="icon-btn result-replace-btn"
                  title={tx('Заменить в файле ({0})', filePlan.matches.length)}
                  aria-label={tx('Заменить в файле')}
                  onClick={(e) => (e.stopPropagation(), replaceInFile(r.id))}
                >
                  <Icon icon={Replace} size={13} />
                </button>
              )}
              {r.hits.length > 0 && <span className="count">{r.hits.length}</span>}
            </div>
            {!closed &&
              snippets(r.hits, context, lines.length).map(([a, b]) => {
                const raw = context ? lines.slice(a, b + 1).join('\n').trim() || ' ' : lines[a].trim() || ' '
                const renderMd = isNote || r.path.endsWith('.canvas')
                const parts = !renderMd && parsed ? parsed.highlight(raw) : [{ text: raw, hit: false }]
                const hitLine = r.hits.find((h) => h >= a)
                const pdfPage = pdfHash && hitLine !== undefined ? pdfPageForLine(pdfHash, hitLine) : undefined
                const lineMatches = filePlan && hitLine !== undefined ? filePlan.matches.filter((m) => m.line === hitLine) : []
                const showDiff = lineMatches.length > 0 && hitLine !== undefined
                return (
                  <div
                    key={a}
                    className={`result-line${context ? ' context' : ''}${showDiff ? ' has-action result-diff' : ''}`}
                    onClick={(e) => open(e, r.id, isNote ? hitLine : undefined, pdfPage ? `page=${pdfPage}` : undefined)}
                  >
                    {pdfPage && <span className="muted pdf-hit-page">{tx('стр. {0}', pdfPage)} · </span>}
                    {showDiff ? (
                      <>
                        <div className="diff-preview">
                          {diffLineSegments(r.text, hitLine, filePlan!.matches).map((seg, idx) =>
                            seg.kind === 'del' ? (
                              <del key={idx} className="diff-del">{seg.text}</del>
                            ) : seg.kind === 'ins' ? (
                              <ins key={idx} className="diff-ins">{seg.text}</ins>
                            ) : (
                              <span key={idx}>{seg.text}</span>
                            ),
                          )}
                        </div>
                        <button
                          type="button"
                          className="icon-btn result-replace-line-btn"
                          title={tx('Заменить на строке')}
                          aria-label={tx('Заменить на строке')}
                          onClick={(e) => (e.stopPropagation(), replaceOnLine(r.id, hitLine))}
                        >
                          <Icon icon={Replace} size={12} />
                        </button>
                      </>
                    ) : renderMd ? (
                      <MarkdownSnippet text={raw} highlight={parsed?.highlight} />
                    ) : (
                      parts.map((p, k) => (p.hit ? <mark key={k} className="search-hit">{p.text}</mark> : p.text))
                    )}
                  </div>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}

/** Renders the results of a ```query block into `el`, refreshing automatically when the vault changes. */
export function renderQueryBlock(el: HTMLElement, query: string, deps: { vault: Vault; openNote: (id: string, line?: number, inNewTab?: boolean, sub?: string) => void }) {
  el.classList.add('query-block')
  if (query.trim()) ensurePdfIndex(deps.vault)
  const draw = () => {
    el.replaceChildren()
    const div = (cls: string, text: string, onClick?: () => void) => {
      const d = document.createElement('div')
      d.className = cls
      d.textContent = text
      if (onClick) d.addEventListener('click', onClick)
      return d
    }
    const q = parseQuery(query)
    if (!q) return el.append(div('muted', tx('Пустой запрос')))
    const results = sortResults(runSearch(deps.vault, query), 'relevance')
    el.append(div('panel-count', tx("Найдено: {0}", results.length)))
    for (const r of results) {
      const box = div('result', '')
      const lines = r.text.split('\n')
      const pdfHash = mediaKind(r.path) === 'pdf' ? deps.vault.entry(r.id)?.hash : undefined
      box.append(div('result-title', r.path.replace(/\.md$/, ''), () => deps.openNote(r.id)))
      for (const i of r.hits.slice(0, 3)) {
        const pdfPage = pdfHash ? pdfPageForLine(pdfHash, i) : undefined
        const row = div('result-line', '', () => deps.openNote(r.id, r.path.endsWith('.md') ? i : undefined, undefined, pdfPage ? `page=${pdfPage}` : undefined))
        const raw = lines[i].trim() || ' '
        if (pdfPage) {
          const badge = document.createElement('span')
          badge.className = 'muted pdf-hit-page'
          badge.textContent = `${tx('стр. {0}', pdfPage)} · `
          row.append(badge)
        }
        if (r.path.endsWith('.md') || r.path.endsWith('.canvas')) {
          const body = div('snippet-md', '')
          renderSnippetInto(body, raw, q.highlight)
          row.append(body)
        } else {
          for (const p of q.highlight(raw)) {
            if (p.hit) {
              const m = document.createElement('mark')
              m.className = 'search-hit'
              m.textContent = p.text
              row.append(m)
            } else row.append(p.text)
          }
        }
        box.append(row)
      }
      el.append(box)
    }
  }
  draw()
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (!el.isConnected) {
      clearTimeout(timer)
      offVault()
      offPdf()
      return
    }
    clearTimeout(timer)
    timer = setTimeout(() => el.isConnected && draw(), 250)
  }
  const offVault = deps.vault.subscribe(schedule)
  const offPdf = onPdfIndexChange(schedule)
}

/** Commands: search for the editor's selection, and global Search & Replace (Ctrl+Shift+H). */
export function searchCommands(ctx: AppCtx): Command[] {
  return [
    {
      id: 'search-selection',
      label: tx('Искать выделенный текст'),
      run: () => {
        const view = ctx.activeEditor()
        const sel = view?.state.selection.main
        const text = view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to).trim() : ''
        if (!text) return ctx.showLeft('search')
        ctx.search(/[\s()"]/.test(text) || text.startsWith('-') ? `"${text.replace(/"/g, '\\"')}"` : text)
      },
    },
    {
      id: 'search-replace',
      label: tx('Поиск и замена по всему хранилищу'),
      hotkey: 'Ctrl+Shift+H',
      run: () => {
        requestSearchReplace()
        ctx.showLeft('search')
      },
    },
  ]
}
