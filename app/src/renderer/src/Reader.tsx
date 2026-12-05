import { useEffect, useRef } from 'react'
import type * as Y from 'yjs'
import { applyTextDiff } from '../../../../shared/diff.ts'
import { type EmbedSource, enhance, renderMarkdown } from './markdown'
import { cssClasses, readFrontmatter, renderProperties, withFrontmatter } from './properties'
import { onRenderChange, renderSettings } from './renderSettings'

const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)\]/

type Props = {
  doc: Y.Doc
  open: (target: string) => void
  embed: EmbedSource
  refreshKey: number
  /** A date property's link: open that day's daily note ("YYYY-MM-DD"). */
  openDate?: (date: string) => void
}

/** Reading view: the note rendered; properties and checkboxes stay editable. */
export function Reader({ doc, open, embed, refreshKey, openDate }: Props) {
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const ytext = doc.getText('text')
    const el = root.current!
    let timer: ReturnType<typeof setTimeout> | undefined

    const render = () => {
      const text = ytext.toString()
      const fm = readFrontmatter(text)
      const parts: HTMLElement[] = []
      const mode = renderSettings().propertiesMode
      if (fm && mode === 'visible') {
        const panel = renderProperties(fm.yaml, (yaml) => applyTextDiff(ytext, withFrontmatter(ytext.toString(), yaml)), { openDate })
        if (panel) parts.push(panel)
      } else if (fm && mode === 'source' && fm.yaml.trim()) {
        const pre = document.createElement('pre')
        pre.className = 'frontmatter-source'
        pre.textContent = `---\n${fm.yaml}---`
        parts.push(pre)
      }
      const body = document.createElement('div')
      body.className = 'markdown-body'
      const fmLines = fm ? text.slice(0, fm.end).split('\n').length - 1 : 0
      body.innerHTML = renderMarkdown(text.slice(fm?.end ?? 0), fmLines)
      enhance(body, embed)
      parts.push(body)
      el.className = ['reader', ...(fm ? cssClasses(text.slice(0, fm.end)) : [])].join(' ')
      el.replaceChildren(...parts)
    }
    const onChange = () => {
      clearTimeout(timer)
      timer = setTimeout(render, 150)
    }

    el.onclick = (e) => {
      const target = e.target as HTMLElement
      const internal = target.closest<HTMLElement>('a.internal-link')
      if (internal) return open(internal.dataset.target!)
      const external = target.closest<HTMLAnchorElement>('a[href]')
      if (external) {
        e.preventDefault()
        const href = external.getAttribute('href')!
        if (href.startsWith('#')) {
          // a footnote and its back-link: scroll within this note (ids repeat across open notes)
          ;[...el.querySelectorAll<HTMLElement>('[id]')].find((x) => x.id === href.slice(1))?.scrollIntoView({ block: 'center' })
        } else if (/^(https?|mailto):/i.test(href)) window.open(external.href)
        else open(decodeURIComponent(href).replace(/\.md$/, ''))
        return
      }
      if (target.matches('input.task-checkbox') && !target.closest('.embed')) toggleTask(ytext, Number(target.closest<HTMLElement>('li[data-line]')?.dataset.line))
    }

    render()
    renderRef.current = () => {
      if (el.querySelector(".embed")) onChange() // only notes with embeds follow other notes
    }
    ytext.observe(onChange)
    const offSettings = onRenderChange(onChange)
    return () => {
      ytext.unobserve(onChange)
      offSettings()
      clearTimeout(timer)
    }
  }, [doc, open, embed, openDate])

  // Embedded notes changed: render again.
  const renderRef = useRef<() => void>(() => {})
  useEffect(() => {
    renderRef.current()
  }, [refreshKey])

  return <div className="reader" ref={root} />
}

function toggleTask(ytext: Y.Text, line: number) {
  if (!Number.isInteger(line)) return
  const lines = ytext.toString().split('\n')
  const m = TASK.exec(lines[line] ?? '')
  if (!m) return
  const at = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + m[1].length
  ytext.doc!.transact(() => {
    ytext.delete(at, 1)
    ytext.insert(at, m[2] === ' ' ? 'x' : ' ')
  })
}
