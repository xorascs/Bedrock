// Styled CodeMirror 6 Ctrl+F / Ctrl+H search & replace panel in Bedrock's Frost-and-slate token system.
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'
import { ArrowDown, ArrowUp, ChevronRight, type IconNode, Search, X } from 'lucide'
import { tx } from './i18n.ts'

const MAX_COUNT = 1000

/** Counts matches for `query` in `state.doc` (capped at 1000) and reports 1-based index of the selected match. */
export function countMatches(state: EditorState, query: SearchQuery): { current: number; total: number; capped: boolean } {
  if (!query.search || !query.valid) return { current: 0, total: 0, capped: false }
  const { from, to } = state.selection.main
  const cursor = query.getCursor(state.doc)
  let total = 0
  let current = 0
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    total++
    if (!current && step.value.from === from && step.value.to === to) current = total
    if (total >= MAX_COUNT) return { current, total, capped: true }
  }
  return { current, total, capped: false }
}

function lucideSvg(icon: IconNode, size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.75')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const [tag, attrs] of icon) {
    const el = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
    svg.append(el)
  }
  return svg
}

function btn(cls: string, label: string, onClick: () => void, content: string | SVGSVGElement): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = cls
  b.title = label
  b.setAttribute('aria-label', label)
  b.append(content)
  b.addEventListener('click', onClick)
  return b
}

/** Custom @codemirror/search panel: single-row Find bar with live match count, flag pills, and collapsible Replace row. */
export function createSearchPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'cm-search bd-search'

  const q0 = getSearchQuery(view.state)
  let query = q0
  let replaceOpen = !!q0.replace

  const findRow = document.createElement('div')
  findRow.className = 'bd-search-row'

  const toggleBtn = btn('icon-btn bd-search-toggle', tx('Заменить на'), () => setReplaceOpen(!replaceOpen), lucideSvg(ChevronRight, 14))

  const findField = document.createElement('div')
  findField.className = 'bd-search-field'
  const searchIcon = document.createElement('span')
  searchIcon.className = 'bd-search-icon'
  searchIcon.append(lucideSvg(Search, 14))

  const searchInput = document.createElement('input')
  searchInput.type = 'text'
  searchInput.name = 'search'
  searchInput.setAttribute('main-field', 'true')
  searchInput.placeholder = tx('Найти')
  searchInput.value = q0.search
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false

  const countEl = document.createElement('span')
  countEl.className = 'bd-search-count'
  countEl.setAttribute('aria-live', 'polite')
  findField.append(searchIcon, searchInput, countEl)

  const flags = document.createElement('div')
  flags.className = 'bd-search-flags'
  const caseBtn = btn('bd-search-flag', tx('с учётом регистра'), () => commit({ caseSensitive: !query.caseSensitive }), 'Aa')
  const wordBtn = btn('bd-search-flag', tx('целое слово'), () => commit({ wholeWord: !query.wholeWord }), 'ab')
  const reBtn = btn('bd-search-flag', tx('регулярное выражение'), () => commit({ regexp: !query.regexp }), '.*')
  flags.append(caseBtn, wordBtn, reBtn)

  const actions = document.createElement('div')
  actions.className = 'bd-search-actions'
  const prevBtn = btn('icon-btn bd-search-nav', `${tx('назад')} (Shift+Enter)`, () => { findPrevious(view); view.focus() }, lucideSvg(ArrowUp, 14))
  const nextBtn = btn('icon-btn bd-search-nav', `${tx('далее')} (Enter)`, () => { findNext(view); view.focus() }, lucideSvg(ArrowDown, 14))
  const allBtn = btn('bd-search-text', tx('все'), () => { selectMatches(view); view.focus() }, tx('все'))
  const closeBtn = btn('icon-btn bd-search-close', `${tx('закрыть')} (Esc)`, () => { closeSearchPanel(view); view.focus() }, lucideSvg(X, 14))
  actions.append(prevBtn, nextBtn, allBtn, closeBtn)

  findRow.append(toggleBtn, findField, flags, actions)

  const replaceRow = document.createElement('div')
  replaceRow.className = 'bd-search-row bd-search-replace'
  const spacer = document.createElement('span')
  spacer.className = 'bd-search-spacer'
  const replaceField = document.createElement('div')
  replaceField.className = 'bd-search-field'
  const replaceInput = document.createElement('input')
  replaceInput.type = 'text'
  replaceInput.name = 'replace'
  replaceInput.placeholder = tx('Заменить на')
  replaceInput.value = q0.replace
  replaceInput.autocomplete = 'off'
  replaceInput.spellcheck = false
  replaceField.append(replaceInput)

  const replaceActions = document.createElement('div')
  replaceActions.className = 'bd-search-actions'
  const replaceBtn = btn('bd-search-text', tx('заменить'), () => replaceNext(view), tx('заменить'))
  const replaceAllBtn = btn('bd-search-text', tx('заменить все'), () => replaceAll(view), tx('заменить все'))
  replaceActions.append(replaceBtn, replaceAllBtn)
  replaceRow.append(spacer, replaceField, replaceActions)

  dom.append(findRow, replaceRow)

  function setReplaceOpen(open: boolean) {
    replaceOpen = open && !view.state.readOnly
    dom.classList.toggle('has-replace', replaceOpen)
    toggleBtn.setAttribute('aria-expanded', String(replaceOpen))
  }

  function commit(patch: Partial<{ search: string; replace: string; caseSensitive: boolean; regexp: boolean; wholeWord: boolean }> = {}) {
    const next = new SearchQuery({
      search: patch.search ?? searchInput.value,
      replace: patch.replace ?? replaceInput.value,
      caseSensitive: patch.caseSensitive ?? query.caseSensitive,
      regexp: patch.regexp ?? query.regexp,
      wholeWord: patch.wholeWord ?? query.wholeWord,
    })
    if (!next.eq(query)) {
      query = next
      view.dispatch({ effects: setSearchQuery.of(next) })
    }
    sync(view.state)
  }

  function sync(state: EditorState) {
    const ro = state.readOnly
    toggleBtn.hidden = ro
    if (ro && replaceOpen) setReplaceOpen(false)
    const setFlag = (el: HTMLButtonElement, on: boolean) => {
      el.classList.toggle('is-on', on)
      el.setAttribute('aria-pressed', String(on))
    }
    setFlag(caseBtn, query.caseSensitive)
    setFlag(wordBtn, query.wholeWord)
    setFlag(reBtn, query.regexp)

    const invalid = !!query.search && !query.valid
    findField.classList.toggle('is-error', invalid)
    if (!query.search) {
      countEl.textContent = ''
      countEl.classList.remove('is-empty')
    } else if (invalid) {
      countEl.textContent = '!'
      countEl.classList.add('is-empty')
    } else {
      const { current, total, capped } = countMatches(state, query)
      const totalStr = capped ? `${MAX_COUNT - 1}+` : String(total)
      countEl.textContent = total ? (current ? `${current} / ${totalStr}` : totalStr) : '0'
      countEl.classList.toggle('is-empty', total === 0)
    }
    const disabled = !query.search || invalid
    prevBtn.disabled = disabled
    nextBtn.disabled = disabled
    allBtn.disabled = disabled
    replaceBtn.disabled = disabled || ro
    replaceAllBtn.disabled = disabled || ro
  }

  searchInput.addEventListener('input', () => commit())
  replaceInput.addEventListener('input', () => commit())
  dom.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeSearchPanel(view)
      view.focus()
    } else if (e.key === 'Enter' && e.target === searchInput) {
      e.preventDefault()
      if (e.shiftKey) findPrevious(view)
      else findNext(view)
    } else if (e.key === 'Enter' && e.target === replaceInput) {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) replaceAll(view)
      else replaceNext(view)
    }
  })

  // Allows openReplace (Ctrl+H) to expand the replace row cleanly.
  dom.addEventListener('bedrock:open-replace', () => {
    setReplaceOpen(true)
    replaceInput.focus()
    replaceInput.select()
  })

  setReplaceOpen(replaceOpen)
  sync(view.state)

  return {
    dom,
    top: true,
    update(update: ViewUpdate) {
      const next = getSearchQuery(update.state)
      if (!next.eq(query)) {
        query = next
        if (document.activeElement !== searchInput) searchInput.value = next.search
        if (document.activeElement !== replaceInput) replaceInput.value = next.replace
      }
      if (update.docChanged || update.selectionSet || update.transactions.some((tr) => tr.effects.length)) {
        sync(update.state)
      }
    },
  }
}
