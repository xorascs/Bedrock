// ```dialogue in the app: a player (local state: node, flags, history), the checks, the full tree on demand, and JSON.
import { type Dialogue, dialogueStaticHtml, END, parseDialogue, passes, toDialogueJson } from '../../../../shared/dialogue.ts'
import './bases/expr.ts' // the app's language for the messages
import { tx } from './i18n.ts'
import { jsonButton } from './keymapView.ts'

type State = { node: string | null; flags: Set<string> }

export function renderDialogue(el: HTMLElement, source: string) {
  const d = parseDialogue(source)
  el.classList.add('dialogue-box')
  const player = document.createElement('div')
  player.className = 'dlg-player'
  const tree = document.createElement('details')
  tree.className = 'dlg-tree'
  tree.innerHTML = `<summary>${tx('Все узлы ({0})', d.nodes.length)}</summary>${dialogueStaticHtml(d, `dlg-${Math.random().toString(36).slice(2, 8)}`)}`
  let state: State = { node: d.start, flags: new Set() }
  const history: State[] = []
  const go = (next: State) => {
    history.push(state)
    state = next
    draw()
  }
  const draw = () => player.replaceChildren(...view(d, state, go, () => {
    const prev = history.pop()
    if (prev) (state = prev), draw()
  }, () => {
    history.length = 0
    state = { node: d.start, flags: new Set() }
    draw()
  }, history.length > 0))
  draw()
  const issues = document.createElement('div')
  issues.className = 'dlg-issues'
  for (const i of d.issues) {
    const p = document.createElement('div')
    p.className = 'dlg-issue'
    p.textContent = i.message
    issues.append(p)
  }
  el.replaceChildren(player, issues, tree, jsonButton(() => toDialogueJson(d)))
}

function view(d: Dialogue, s: State, go: (next: State) => void, back: () => void, restart: () => void, canBack: boolean): HTMLElement[] {
  const out: HTMLElement[] = []
  const node = d.nodes.find((n) => n.id === s.node)
  const head = document.createElement('div')
  head.className = 'dlg-head'
  head.textContent = node ? `#${node.id}` : s.node && s.node.toUpperCase() === END ? tx('Конец диалога') : d.start ? tx('Узел «{0}» не найден', s.node ?? '') : tx('Пустой диалог')
  const flags = document.createElement('span')
  flags.className = 'dlg-flags'
  flags.textContent = s.flags.size ? [...s.flags].join(', ') : ''
  head.append(flags)
  out.push(head)
  if (node) {
    for (const l of node.lines.filter((l) => passes(l.cond, s.flags))) {
      const p = document.createElement('p')
      p.className = 'dlg-line'
      if (l.speaker) {
        const b = document.createElement('b')
        b.className = 'dlg-speaker'
        b.textContent = `${l.speaker}: `
        p.append(b)
      }
      p.append(l.text)
      out.push(p)
    }
    const choices = document.createElement('div')
    choices.className = 'dlg-choices-live'
    const shown = node.choices.filter((c) => passes(c.cond, s.flags))
    for (const c of shown) {
      const b = button(c.text, () => {
        const flags = new Set(s.flags)
        c.set.forEach((f) => flags.add(f))
        c.unset.forEach((f) => flags.delete(f))
        go({ node: c.target, flags })
      })
      choices.append(b)
    }
    if (!shown.length && node.next) choices.append(button(tx('Дальше →'), () => go({ node: node.next, flags: new Set(s.flags) })))
    if (!shown.length && !node.next) {
      const end = document.createElement('div')
      end.className = 'dlg-end'
      end.textContent = tx('Конец диалога')
      choices.append(end)
    }
    out.push(choices)
  }
  const nav = document.createElement('div')
  nav.className = 'dlg-nav'
  const prev = button(tx('← Назад'), back)
  prev.disabled = !canBack
  nav.append(prev, button(tx('Сначала'), restart))
  out.push(nav)
  return out
}

function button(text: string, run: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.onclick = (e) => (e.stopPropagation(), run())
  return b
}
