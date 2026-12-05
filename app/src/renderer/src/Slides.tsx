// Obsidian's Slides (P2): the note as a full-screen presentation, slides separated by a line with "---".
import { ChevronLeft, ChevronRight, X } from 'lucide'
import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { type EmbedSource, enhance, renderMarkdown } from './markdown'
import { readFrontmatter } from './properties'
import { splitSlides } from './slidesText'
import './slides.css'
import { tx } from './i18n.ts'

export function Slides({ text, embed, onClose }: { text: string; embed: EmbedSource; onClose: () => void }) {
  const slides = splitSlides(text.slice(readFrontmatter(text)?.end ?? 0))
  const [index, setIndex] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const go = (i: number) => setIndex(Math.max(0, Math.min(slides.length - 1, i)))

  useEffect(() => {
    box.current!.innerHTML = renderMarkdown(slides[index] ?? '')
    enhance(box.current!, embed)
  }, [index, text]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void document.documentElement.requestFullscreen?.().catch(() => {})
    const onKey = (e: KeyboardEvent) => {
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) setIndex((i) => Math.min(slides.length - 1, i + 1))
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) setIndex((i) => Math.max(0, i - 1))
      else if (e.key === 'Home') setIndex(0)
      else if (e.key === 'End') setIndex(slides.length - 1)
      else if (e.key === 'Escape') onClose()
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('keydown', onKey, true)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [slides.length, onClose])

  return (
    <div className="slides" role="dialog" aria-label={tx("Показ слайдов")}>
      <div className="slide markdown-body" ref={box} onClick={() => go(index + 1)} />
      <div className="slides-bar">
        <button className="icon-btn" title={tx("Назад (←)")} aria-label={tx("Назад")} disabled={index === 0} onClick={() => go(index - 1)}><Icon icon={ChevronLeft} /></button>
        <span>{index + 1} / {slides.length}</span>
        <button className="icon-btn" title={tx("Дальше (→, пробел)")} aria-label={tx("Дальше")} disabled={index === slides.length - 1} onClick={() => go(index + 1)}><Icon icon={ChevronRight} /></button>
        <button className="icon-btn" title={tx("Закончить (Esc)")} aria-label={tx("Закончить")} onClick={onClose}><Icon icon={X} /></button>
      </div>
    </div>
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
