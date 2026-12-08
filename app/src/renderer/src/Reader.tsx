import { ChevronRight, createElement } from 'lucide'
import { useEffect, useRef } from 'react'
import type * as Y from 'yjs'
import { applyTextDiff } from '../../../../shared/diff.ts'
import { getEditorSettings } from './editorSettings'
import { type EmbedSource, enhance, renderMarkdown } from './markdown'
import { handleCleanCopy } from './paste'
import { cssClasses, readFrontmatter, renderProperties, withFrontmatter } from './properties'
import { onRenderChange, renderSettings } from './renderSettings'
import { isLongPressSuppressed } from './mobile'
import { findTableTaskOffset } from './tables'
import { tx } from './i18n.ts'
import { BLOCK_EDIT, type BlockEdit, locateBlockEdit } from './bases/blockEdit'
import { githubConfig, subscribeGithub } from './githubClient'

const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)\]/

type Props = {
  doc: Y.Doc
  open: (target: string) => void
  embed: EmbedSource
  refreshKey: number
  /** A date property's link: open that day's daily note ("YYYY-MM-DD"). */
  openDate?: (date: string) => void
  /** Switches from Reading view to Editing mode when `doubleTapToEdit` is enabled. */
  onEdit?: () => void
  /** Read-only vault access: blocks writing slider edits back to the note. */
  readOnly?: boolean
}

/** Reading view: the note rendered; properties and checkboxes stay editable. */
export function Reader({ doc, open, embed, refreshKey, openDate, onEdit, readOnly = false }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const embedRef = useRef(embed)
  embedRef.current = embed
  const onEditRef = useRef(onEdit)
  onEditRef.current = onEdit
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly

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
      enhance(body, (t) => embedRef.current(t))
      attachReaderFolding(body)
      parts.push(body)
      el.className = ['reader', ...(fm ? cssClasses(text.slice(0, fm.end)) : [])].join(' ')
      el.replaceChildren(...parts)
    }
    const onChange = () => {
      clearTimeout(timer)
      timer = setTimeout(render, 150)
    }

    el.onclick = (e) => {
      if (isLongPressSuppressed()) return
      const target = e.target as HTMLElement
      const internal = target.closest<HTMLElement>('a.internal-link')
      if (internal) return open(internal.dataset.target!)
      const external = target.closest<HTMLAnchorElement>('a[href]')
      if (external) {
        e.preventDefault()
        const href = external.getAttribute('href')!
        if (href.startsWith('#')) {
          // a footnote and its back-link: scroll within this note (ids repeat across open notes); otherwise follow #Heading
          const anchor = [...el.querySelectorAll<HTMLElement>('[id]')].find((x) => x.id === href.slice(1))
          if (anchor) anchor.scrollIntoView({ block: 'center' })
          else open(decodeURIComponent(href))
        } else if (/^(https?|mailto):/i.test(href)) window.open(external.href)
        else open(decodeURIComponent(href).replace(/\.md(?=#|$)/i, ''))
        return
      }
      if (target.matches('input.task-checkbox') && !target.closest('.embed')) {
        const cell = target.closest<HTMLTableCellElement>('td[data-line][data-col], th[data-line][data-col]')
        if (cell) toggleTableTask(ytext, Number(cell.dataset.line), Number(cell.dataset.col), Number(target.dataset.taskIndex ?? 0))
        else toggleTask(ytext, Number(target.closest<HTMLElement>('li[data-line]')?.dataset.line))
      }
    }

    // A calc slider released in this note (not in an embedded one): write that one line.
    const onBlockEdit = (e: Event) => {
      if (readOnlyRef.current || (e.target as HTMLElement).closest('.embed')) return
      const at = locateBlockEdit(ytext.toString(), (e as CustomEvent<BlockEdit>).detail)
      if (at) ytext.doc!.transact(() => (ytext.delete(at.from, at.to - at.from), ytext.insert(at.from, at.insert)))
    }
    el.addEventListener(BLOCK_EDIT, onBlockEdit)
    el.oncopy = (e) => handleCleanCopy(e, el)
    el.ondblclick = (e) => {
      if (!onEditRef.current || !getEditorSettings().doubleTapToEdit) return
      const target = e.target as HTMLElement | null
      if (!target || target.closest('a, button, input, textarea, select, label, .properties, .embed, .reader-fold, pre, code, .dialogue-box, .keymap-box, .calc-block')) return
      onEditRef.current()
    }

    render()
    renderRef.current = () => {
      if (el.querySelector('.embed, .calc-block[data-uses]')) onChange() // only notes with embeds or calc use: follow other notes
    }
    ytext.observe(onChange)
    const offSettings = onRenderChange(onChange)
    const offGh = subscribeGithub(() => {
      if (githubConfig() && el.querySelector('.unity-link, .gh-badge')) onChange()
    })
    return () => {
      el.removeEventListener(BLOCK_EDIT, onBlockEdit)
      el.oncopy = null
      el.ondblclick = null
      ytext.unobserve(onChange)
      offSettings()
      offGh()
      clearTimeout(timer)
    }
  }, [doc, open, openDate])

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

function toggleTableTask(ytext: Y.Text, line: number, col: number, taskIndex: number) {
  if (!Number.isInteger(line) || !Number.isInteger(col)) return
  const lines = ytext.toString().split('\n')
  const found = findTableTaskOffset(lines[line] ?? '', col, taskIndex)
  if (!found) return
  const at = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + found.offset
  ytext.doc!.transact(() => {
    ytext.delete(at, 1)
    ytext.insert(at, found.status === ' ' ? 'x' : ' ')
  })
}

/** Heading and nested-list folding in Reading View, following Editor fold settings. */
function attachReaderFolding(body: HTMLElement) {
  const { foldHeading, foldIndent } = getEditorSettings()
  if (foldHeading) {
    const children = [...body.children] as HTMLElement[]
    for (let i = 0; i < children.length; i++) {
      const h = children[i]
      const hm = /^H([1-6])$/.exec(h.tagName)
      if (!hm) continue
      const level = Number(hm[1])
      const section: HTMLElement[] = []
      for (let j = i + 1; j < children.length; j++) {
        const nm = /^H([1-6])$/.exec(children[j].tagName)
        if (nm && Number(nm[1]) <= level) break
        section.push(children[j])
      }
      if (!section.length) continue
      h.classList.add('has-fold')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'reader-fold'
      btn.setAttribute('aria-label', tx('Свернуть'))
      btn.append(createElement(ChevronRight, { width: 14, height: 14, 'stroke-width': 2 }))
      btn.onclick = (e) => {
        e.stopPropagation()
        const folded = h.classList.toggle('is-folded')
        for (const el of section) el.hidden = folded
      }
      h.prepend(btn)
    }
  }
  if (foldIndent) {
    for (const li of body.querySelectorAll<HTMLElement>('li')) {
      const nested = [...li.children].filter((c): c is HTMLElement => c.tagName === 'UL' || c.tagName === 'OL')
      if (!nested.length) continue
      li.classList.add('has-fold')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'reader-fold'
      btn.setAttribute('aria-label', tx('Свернуть'))
      btn.append(createElement(ChevronRight, { width: 14, height: 14, 'stroke-width': 2 }))
      btn.onclick = (e) => {
        e.stopPropagation()
        const folded = li.classList.toggle('is-folded')
        for (const el of nested) el.hidden = folded
      }
      li.prepend(btn)
    }
  }
}
