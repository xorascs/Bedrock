// ```dialogue``` block: a branching conversation written as text, checked as you type and playable in the note.
//   # start
//   Торговец: Чего тебе?
//   ? !has_key Торговец: Без ключа не пущу.
//   > Купить ключ [set: has_key] -> shop
//   ? has_key > Пройти -> gate
//   > Уйти -> END
//   # shop
//   -> start                (no choices: "Continue" goes there)
// `? flag` / `? !flag` before a line or a choice shows it only when the flag is (not) set; alone on a line it guards
// the next one. Lines before the first "# id" form the node "start". Shared by the app and the public site.
import { tx } from './expr.ts'

export type Cond = { flag: string; not: boolean } | null
export type DialogueLine = { speaker: string; text: string; cond: Cond; line: number }
export type DialogueChoice = { text: string; target: string; cond: Cond; set: string[]; unset: string[]; line: number }
export type DialogueNode = { id: string; lines: DialogueLine[]; choices: DialogueChoice[]; next: string | null; line: number }
export type DialogueIssue = { line: number; message: string }
export type Dialogue = { start: string | null; nodes: DialogueNode[]; issues: DialogueIssue[] }

export const END = 'END'
const ID = /^[\p{L}\p{N}_.-]+$/u

export function parseDialogue(source: string): Dialogue {
  const nodes: DialogueNode[] = []
  const issues: DialogueIssue[] = []
  let node: DialogueNode | null = null
  let pending: Cond = null // a guard alone on its line, for the next one
  const here = (line: number) => node ?? (nodes.push((node = { id: 'start', lines: [], choices: [], next: null, line })), node)

  source.split('\n').forEach((raw, i) => {
    const n = i + 1
    let s = raw.trim()
    if (!s || s.startsWith('//')) return
    const head = /^#\s*(.+)$/.exec(s)
    if (head) {
      const id = head[1].trim()
      if (!ID.test(id)) issues.push({ line: n, message: tx('Строка {0}: имя узла «{1}» — только буквы, цифры, _ . -', n, id) })
      nodes.push((node = { id, lines: [], choices: [], next: null, line: n }))
      pending = null
      return
    }
    let cond = pending
    pending = null
    const guard = /^\?\s*(!?)([\p{L}\p{N}_.-]+)\s*(.*)$/u.exec(s)
    if (guard) {
      cond = { flag: guard[2], not: guard[1] === '!' }
      s = guard[3].trim()
      if (!s) return void (pending = cond)
    }
    const at = here(n)
    const goto = /^->\s*(\S+)$/.exec(s)
    if (goto) {
      at.next = goto[1]
      return
    }
    if (s.startsWith('>')) {
      const m = /^>\s*(.*?)\s*->\s*(\S+)\s*$/.exec(s)
      if (!m) return issues.push({ line: n, message: tx('Строка {0}: у выбора нет перехода «-> узел»', n) })
      const set: string[] = [], unset: string[] = []
      const text = m[1].replace(/\[(set|unset)\s*:\s*([^\]]+)\]/gi, (_, k: string, list: string) => {
        for (const f of list.split(',').map((x) => x.trim()).filter(Boolean)) (k.toLowerCase() === 'set' ? set : unset).push(f)
        return ''
      }).trim()
      at.choices.push({ text: text || m[2], target: m[2], cond, set, unset, line: n })
      return
    }
    const said = /^([^:]{1,40}):\s+(.+)$/.exec(s)
    at.lines.push(said ? { speaker: said[1].trim(), text: said[2], cond, line: n } : { speaker: '', text: s, cond, line: n })
  })

  // checks: duplicate ids, broken targets, unreachable nodes (cycles are fine)
  const byId = new Map<string, DialogueNode>()
  for (const nd of nodes) {
    if (byId.has(nd.id)) issues.push({ line: nd.line, message: tx('Строка {0}: узел «{1}» уже есть', nd.line, nd.id) })
    else byId.set(nd.id, nd)
  }
  const known = (t: string) => t.toUpperCase() === END || byId.has(t)
  for (const nd of nodes) {
    for (const c of nd.choices) if (!known(c.target)) issues.push({ line: c.line, message: tx('Строка {0}: нет узла «{1}»', c.line, c.target) })
    if (nd.next && !known(nd.next)) issues.push({ line: nd.line, message: tx('Узел «{0}»: переход на несуществующий «{1}»', nd.id, nd.next) })
  }
  const start = byId.has('start') ? 'start' : (nodes[0]?.id ?? null)
  if (!start) issues.push({ line: 1, message: tx('Нет ни одного узла: начните с «# start»') })
  else {
    const seen = new Set<string>([start])
    const queue = [start]
    while (queue.length) {
      const nd = byId.get(queue.shift()!)
      for (const t of [...(nd?.choices.map((c) => c.target) ?? []), ...(nd?.next ? [nd.next] : [])]) {
        if (byId.has(t) && !seen.has(t)) (seen.add(t), queue.push(t))
      }
    }
    for (const nd of byId.values()) if (!seen.has(nd.id)) issues.push({ line: nd.line, message: tx('Узел «{0}» недостижим из «{1}»', nd.id, start) })
  }
  return { start, nodes, issues: issues.sort((a, b) => a.line - b.line) }
}

/** Whether a guarded line or choice shows with these flags. */
export const passes = (cond: Cond, flags: ReadonlySet<string>) => !cond || flags.has(cond.flag) !== cond.not

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)
const condHtml = (c: Cond) => (c ? `<span class="dlg-cond">${c.not ? '!' : ''}${esc(c.flag)}</span> ` : '')

/** Every node with its lines and choices, choices linking to their targets: readable without JavaScript (the site). */
export function dialogueStaticHtml(d: Dialogue, prefix = 'dlg'): string {
  const anchor = (id: string) => `${prefix}-${encodeURIComponent(id).replace(/%/g, '_')}`
  const target = (t: string) => (t.toUpperCase() === END ? `<span class="dlg-end">${esc(tx('конец'))}</span>` : `<a href="#${anchor(t)}">${esc(t)}</a>`)
  const nodes = d.nodes.map((n) => {
    const lines = n.lines.map((l) => `<p class="dlg-line">${condHtml(l.cond)}${l.speaker ? `<b class="dlg-speaker">${esc(l.speaker)}:</b> ` : ''}${esc(l.text)}</p>`).join('')
    const flags = (c: DialogueChoice) => [...c.set.map((f) => `+${f}`), ...c.unset.map((f) => `−${f}`)].map((f) => `<span class="dlg-flag">${esc(f)}</span>`).join(' ')
    const choices = n.choices.map((c) => `<li>${condHtml(c.cond)}${esc(c.text)} ${flags(c)} → ${target(c.target)}</li>`).join('')
    const next = n.next ? `<p class="dlg-next">→ ${target(n.next)}</p>` : ''
    return `<section class="dlg-node" id="${anchor(n.id)}"><div class="dlg-id">#${esc(n.id)}${n.id === d.start ? ` <span class="dlg-start">${esc(tx('старт'))}</span>` : ''}</div>${lines}${choices ? `<ul class="dlg-choices">${choices}</ul>` : ''}${next}</section>`
  }).join('')
  const issues = d.issues.map((i) => `<div class="dlg-issue">${esc(i.message)}</div>`).join('')
  return `<div class="dlg-static">${nodes}${issues}</div>`
}

/** JsonUtility-friendly: { start, nodes: [{ id, next, lines: [{ speaker, text, flag, not }], choices: [{ text, target, flag, not, set, unset }] }] }. */
export function toDialogueJson(d: Dialogue): string {
  const cond = (c: Cond) => ({ flag: c?.flag ?? '', not: c?.not ?? false })
  return JSON.stringify({
    start: d.start ?? '',
    nodes: d.nodes.map((n) => ({
      id: n.id,
      next: n.next ?? '',
      lines: n.lines.map((l) => ({ speaker: l.speaker, text: l.text, ...cond(l.cond) })),
      choices: n.choices.map((c) => ({ text: c.text, target: c.target, ...cond(c.cond), set: c.set, unset: c.unset })),
    })),
  }, null, 2) + '\n'
}
