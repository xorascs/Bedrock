// ```keymap``` block: a game's controls by context, with clashes found before they reach the Input System.
//   [Пешком]
//   W / Up | Вперёд
//   E | Взаимодействие | Hold — подобрать
//   [Общее]
//   Esc | Пауза
// Contexts named Общее / General / Global apply everywhere: a key bound there clashes with the same key in any context.
// Shared by the app (Live Preview, Reading, PDF, web, Android) and the public site: plain HTML, every value escaped.

import { tx } from './expr.ts'

export type Binding = { key: string; norm: string; action: string; note: string; line: number }
export type KeymapContext = { name: string; general: boolean; rows: Binding[] }
export type KeymapIssue = { line: number; level: 'conflict' | 'overlap'; message: string }
export type Keymap = { contexts: KeymapContext[]; issues: KeymapIssue[] }

const GENERAL = /^(общее|общие|general|global|всегда|any)$/i
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const
const SYNONYMS: Record<string, string> = {
  ctrl: 'Ctrl', control: 'Ctrl', ктрл: 'Ctrl', strg: 'Ctrl',
  alt: 'Alt', option: 'Alt', opt: 'Alt',
  shift: 'Shift', шифт: 'Shift',
  cmd: 'Meta', command: 'Meta', win: 'Meta', meta: 'Meta', super: 'Meta',
  лкм: 'LMB', lmb: 'LMB', mouse0: 'LMB', 'left click': 'LMB', leftclick: 'LMB',
  пкм: 'RMB', rmb: 'RMB', mouse1: 'RMB', 'right click': 'RMB', rightclick: 'RMB',
  скм: 'MMB', mmb: 'MMB', mouse2: 'MMB', колесо: 'Wheel', wheel: 'Wheel', scroll: 'Wheel',
  пробел: 'Space', space: 'Space', spacebar: 'Space',
  esc: 'Esc', escape: 'Esc', энтер: 'Enter', enter: 'Enter', return: 'Enter', ввод: 'Enter',
  tab: 'Tab', таб: 'Tab', backspace: 'Backspace', del: 'Delete', delete: 'Delete',
  up: 'Up', вверх: 'Up', '↑': 'Up', down: 'Down', вниз: 'Down', '↓': 'Down', left: 'Left', влево: 'Left', '←': 'Left', right: 'Right', вправо: 'Right', '→': 'Right',
}
const HOLD = /^(hold|удерж(ание|ать|ивать)?|зажать)\s+|\s*\((hold|удерж(ание|ать)?|зажать)\)$/i
const PRESS = /^(press|нажать|нажатие)\s+|\s*\((press|нажатие)\)$/i

/**
 * One key combination in a canonical form: modifiers in a fixed order (Ctrl+Alt+Shift+Meta), synonyms merged
 * (ЛКМ = LMB = Mouse0, Пробел = Space), letters upper-case; "Hold E" / "E (Hold)" become "E:hold".
 */
export function normalizeKey(raw: string): string {
  let s = raw.trim().replace(/\s+/g, ' ')
  const hold = HOLD.test(s)
  s = s.replace(HOLD, '').replace(PRESS, '').trim()
  const parts = s.split(/\s*\+\s*/).filter(Boolean).map((p) => {
    const lower = p.toLowerCase()
    if (SYNONYMS[lower]) return SYNONYMS[lower]
    return p.length === 1 ? p.toUpperCase() : /^f\d{1,2}$/i.test(p) ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1).toLowerCase()
  })
  const mods = MODS.filter((m) => parts.includes(m))
  const keys = parts.filter((p) => !(MODS as readonly string[]).includes(p))
  return [...mods, ...[...new Set(keys)].sort()].join('+') + (hold ? ':hold' : '')
}

/** The key without modifiers and hold: V for Ctrl+V and V:hold. */
const baseOf = (norm: string) => norm.replace(/:hold$/, '').split('+').filter((p) => !(MODS as readonly string[]).includes(p)).join('+')

export function parseKeymap(source: string): Keymap {
  const contexts: KeymapContext[] = []
  const issues: KeymapIssue[] = []
  let current: KeymapContext | null = null
  source.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('//') || (line.startsWith('#') && !line.includes('|'))) return
    const head = /^\[(.+)\]$/.exec(line)
    if (head) {
      const name = head[1].trim()
      current = contexts.find((c) => c.name === name) ?? null
      if (!current) contexts.push((current = { name, general: GENERAL.test(name), rows: [] }))
      return
    }
    const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
    if (cells.length < 2 || !cells[0] || !cells[1]) return issues.push({ line: i + 1, level: 'conflict', message: tx('Строка {0}: ожидалось «Клавиша | Действие | Примечание»', i + 1) })
    if (!current) contexts.push((current = { name: 'Общее', general: true, rows: [] }))
    // "W / Up" or "W, Up": several keys for one action
    for (const key of cells[0].split(/\s*(?:\/|,|\bили\b|\bor\b)\s*/i).filter(Boolean)) {
      current.rows.push({ key, norm: normalizeKey(key), action: cells[1], note: cells.slice(2).join(' | '), line: i + 1 })
    }
  })
  const general = contexts.filter((c) => c.general).flatMap((c) => c.rows)
  for (const ctx of contexts) {
    // against the same context, and (for other contexts) against the general one
    const others = ctx.general ? [] : general
    ctx.rows.forEach((b, i) => {
      const pool = [...ctx.rows.slice(0, i), ...others]
      const same = pool.find((o) => o.norm === b.norm)
      if (same) {
        issues.push({ line: b.line, level: 'conflict', message: (others.includes(same) ? tx('{0}: «{1}» и «{2}» на одной клавише (с общим контекстом) [{3}]', b.key, b.action, same.action, ctx.name) : tx('{0}: «{1}» и «{2}» на одной клавише [{3}]', b.key, b.action, same.action, ctx.name)) })
        return
      }
      const near = pool.find((o) => o.norm !== b.norm && baseOf(o.norm) === baseOf(b.norm))
      if (near) issues.push({ line: b.line, level: 'overlap', message: tx('{0} и {1}: одна клавиша с разными модификаторами или удержанием — «{2}» / «{3}» [{4}]', b.key, near.key, b.action, near.action, ctx.name) })
    })
  }
  return { contexts, issues: issues.sort((a, b) => a.line - b.line) }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)

/** Key caps per context; a binding in a clash is marked (red: same keys, amber: same key with other modifiers / hold). */
export function keymapHtml(k: Keymap): string {
  const level = new Map<number, KeymapIssue['level']>()
  for (const i of k.issues) if (level.get(i.line) !== 'conflict') level.set(i.line, i.level)
  const caps = (key: string) => {
    const hold = HOLD.test(key.trim())
    const parts = key.trim().replace(HOLD, '').replace(PRESS, '').split(/\s*\+\s*/).filter(Boolean)
    return parts.map((p) => `<kbd>${esc(p)}</kbd>`).join('<span class="km-plus">+</span>') + (hold ? ' <span class="km-hold">hold</span>' : '')
  }
  const ctxHtml = k.contexts.map((c) => {
    const rows = c.rows.map((b) => {
      const l = level.get(b.line)
      return `<tr${l ? ` class="km-${l}"` : ''}><td class="km-keys">${caps(b.key)}</td><td>${esc(b.action)}</td><td class="km-note">${esc(b.note)}</td></tr>`
    }).join('')
    return `<div class="km-context"><div class="km-title">${esc(c.name)}${c.general ? ` <span class="km-general">${esc(tx('везде'))}</span>` : ''}</div><table class="km-table"><tbody>${rows}</tbody></table></div>`
  }).join('')
  const issues = k.issues.map((i) => `<div class="km-issue km-issue-${i.level}">${esc(i.message)}</div>`).join('')
  return `<div class="km-output">${ctxHtml}${issues}</div>`
}

/** { contexts: [{ name, general, bindings: [{ key, action, note }] }] } — keys normalized, ready for an Input System importer. */
export function toKeymapJson(k: Keymap): string {
  return JSON.stringify({ contexts: k.contexts.map((c) => ({ name: c.name, general: c.general, bindings: c.rows.map((b) => ({ key: b.norm, action: b.action, note: b.note })) })) }, null, 2) + '\n'
}
