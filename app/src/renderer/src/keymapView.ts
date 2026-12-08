// ```keymap in the app: the shared caps and clash marks (shared/keymap.ts) plus a JSON button.
import { keymapHtml, parseKeymap, toKeymapJson } from '../../../../shared/keymap.ts'
import './bases/expr.ts' // the app's language for the messages
import { tx } from './i18n.ts'
import { notify } from './notice.ts'

export function renderKeymap(el: HTMLElement, source: string) {
  const k = parseKeymap(source)
  el.classList.add('keymap-box')
  el.innerHTML = keymapHtml(k) // built from escaped values only
  el.append(jsonButton(() => toKeymapJson(k)))
}

/** A small "JSON" button copying the block's data (an Input System / dialogue importer reads it). */
export function jsonButton(json: () => string): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'block-actions'
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = 'JSON'
  b.title = tx('Скопировать JSON для Unity')
  b.onclick = (e) => {
    e.stopPropagation()
    void navigator.clipboard.writeText(json()).then(() => notify(tx('{0} скопирован', 'JSON'), 'info'))
  }
  bar.append(b)
  return bar
}
