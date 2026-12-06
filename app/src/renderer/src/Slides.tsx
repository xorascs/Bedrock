// Obsidian's Slides: the note as a full-screen presentation; "---" between slides, "--" for vertical ones,
// "+ item" lists shown one item at a time, speaker notes after a "note:" line.
import { ChevronLeft, ChevronRight, LayoutGrid, NotebookText, X } from 'lucide'
import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { type EmbedSource, enhance, renderMarkdown } from './markdown'
import { readFrontmatter } from './properties'
import { markFragments, splitDeck } from './slidesText'
import './slides.css'
import { tx } from './i18n.ts'

/** Renders one slide's Markdown into `el`; returns its fragments in order. */
function draw(el: HTMLElement, text: string, embed: EmbedSource): HTMLElement[] {
  el.innerHTML = renderMarkdown(markFragments(text))
  enhance(el, embed)
  return [...el.querySelectorAll<HTMLElement>('.slide-fragment')].map((m) => m.closest('li') ?? m)
}

export function Slides({ text, embed, onClose, open }: { text: string; embed: EmbedSource; onClose: () => void; open?: (target: string) => void }) {
  const deck = splitDeck(text.slice(readFrontmatter(text)?.end ?? 0))
  const [index, setIndex] = useState(0)
  const [shown, setShown] = useState(0) // fragments of this slide revealed so far
  const [overview, setOverview] = useState(false)
  const [notes, setNotes] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const frags = useRef<HTMLElement[]>([])
  const slide = deck[index] ?? deck[0]

  const goTo = (i: number, revealAll = false) => {
    const k = Math.max(0, Math.min(deck.length - 1, i))
    setIndex(k)
    setShown(revealAll ? Number.MAX_SAFE_INTEGER : 0)
  }
  // next / previous step: a fragment first, then the slide
  const step = (dir: 1 | -1) => {
    if (dir > 0 && shown < frags.current.length) return setShown(shown + 1)
    if (dir < 0 && shown > 0 && shown <= frags.current.length) return setShown(shown - 1)
    goTo(index + dir, dir < 0)
  }
  // ← → between columns (their first slide), ↑ ↓ within a column
  const column = (dir: 1 | -1) => {
    const h = slide.h + dir
    const i = deck.findIndex((s) => s.h === h)
    if (i >= 0) goTo(i)
  }
  const row = (dir: 1 | -1) => {
    const i = deck.findIndex((s) => s.h === slide.h && s.v === slide.v + dir)
    if (i >= 0) goTo(i)
  }

  useEffect(() => {
    if (overview) return
    frags.current = draw(box.current!, slide.text, embed)
  }, [index, text, overview]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    frags.current.forEach((f, i) => f.classList.toggle('slide-hidden', i >= shown))
  }, [shown, index, text, overview])

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e: KeyboardEvent) => {
    if (overview && e.key === 'Escape') setOverview(false)
    else if (['PageDown', ' ', 'Enter'].includes(e.key)) step(1)
    else if (['PageUp', 'Backspace'].includes(e.key)) step(-1)
    else if (e.key === 'ArrowRight') (shown < frags.current.length ? setShown(shown + 1) : column(1))
    else if (e.key === 'ArrowLeft') column(-1)
    else if (e.key === 'ArrowDown') row(1)
    else if (e.key === 'ArrowUp') row(-1)
    else if (e.key === 'Home') goTo(0)
    else if (e.key === 'End') goTo(deck.length - 1)
    else if (e.key === 'o' || e.key === 'O' || e.key === 'щ' || e.key === 'Щ') setOverview(!overview)
    else if (e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы') setNotes(!notes)
    else if (e.key === 'Escape') onClose()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  useEffect(() => {
    void document.documentElement.requestFullscreen?.().catch(() => {})
    const onKey = (e: KeyboardEvent) => keys.current(e)
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('keydown', onKey, true)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  // links work during the show; a click elsewhere goes on
  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    const link = t.closest<HTMLElement>('a.internal-link')
    if (link?.dataset.target && open) {
      onClose()
      return open(link.dataset.target)
    }
    const web = t.closest<HTMLAnchorElement>('a[href^="http"]')
    if (web) {
      e.preventDefault()
      return void window.open(web.href)
    }
    step(1)
  }

  return (
    <div className="slides" role="dialog" aria-label={tx("Показ слайдов")}>
      {overview ? (
        <div className="slides-overview">
          {deck.map((s, i) => (
            <Thumb key={i} text={s.text} embed={embed} active={i === index} label={`${s.h + 1}${s.v ? `.${s.v + 1}` : ''}`} onPick={() => (goTo(i), setOverview(false))} />
          ))}
        </div>
      ) : (
        <div className="slide markdown-body" ref={box} onClick={onClick} />
      )}
      {notes && !overview && <div className="slides-notes">{slide.notes || <span className="muted">{tx("Заметок докладчика нет (строка «note:» в слайде)")}</span>}</div>}
      <div className="slides-bar">
        <button className="icon-btn" title={tx("Назад (←)")} aria-label={tx("Назад")} disabled={index === 0 && shown === 0} onClick={() => step(-1)}><Icon icon={ChevronLeft} /></button>
        <span>{slide.h + 1}{slide.v ? `.${slide.v + 1}` : ''} / {new Set(deck.map((d) => d.h)).size}</span>
        <button className="icon-btn" title={tx("Дальше (→, пробел)")} aria-label={tx("Дальше")} disabled={index === deck.length - 1 && shown >= frags.current.length} onClick={() => step(1)}><Icon icon={ChevronRight} /></button>
        <button className={`icon-btn${overview ? ' is-on' : ''}`} title={tx("Обзор слайдов (O)")} aria-label={tx("Обзор слайдов")} onClick={() => setOverview(!overview)}><Icon icon={LayoutGrid} /></button>
        <button className={`icon-btn${notes ? ' is-on' : ''}`} title={tx("Заметки докладчика (S)")} aria-label={tx("Заметки докладчика")} onClick={() => setNotes(!notes)}><Icon icon={NotebookText} /></button>
        <button className="icon-btn" title={tx("Закончить (Esc)")} aria-label={tx("Закончить")} onClick={onClose}><Icon icon={X} /></button>
      </div>
    </div>
  )
}

function Thumb({ text, embed, active, label, onPick }: { text: string; embed: EmbedSource; active: boolean; label: string; onPick: () => void }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => void draw(el.current!, text, embed), [text, embed])
  return (
    <button className={`slides-thumb${active ? ' active' : ''}`} onClick={onPick} title={label}>
      <div className="slides-thumb-page markdown-body" ref={el} />
      <span className="slides-thumb-label">{label}</span>
    </button>
  )
}

/** Footnotes of a note (P2 "Footnotes view"): definitions in order, how often each is referenced, click to jump. */
export function FootnotesView({ text, onJump }: { text: string; onJump: (line: number) => void }) {
  const notes = footnotesOf(text)
  if (!notes.length) return <div className="panel muted">{tx("Сносок нет. Сноска: [^1] в тексте и строка «[^1]: текст».")}</div>
  return (
    <div className="panel">
      {notes.map((n) => (
        <div key={n.label} className="result" onClick={() => onJump(n.line)}>
          <div className="result-title">[^{n.label}] <span className="muted">{tx("· ссылок: ")}{n.refs}</span></div>
          <div className="result-line">{n.text || <span className="muted">{tx("(пусто)")}</span>}</div>
        </div>
      ))}
    </div>
  )
}

export function footnotesOf(text: string): { label: string; text: string; line: number; refs: number }[] {
  const lines = text.split('\n')
  const defs = lines.flatMap((l, line) => {
    const m = /^\[\^([^\]]+)\]:\s?(.*)$/.exec(l)
    return m ? [{ label: m[1], text: m[2], line }] : []
  })
  return defs.map((d) => ({ ...d, refs: text.split(`[^${d.label}]`).length - 2 })) // minus the definition itself
}
