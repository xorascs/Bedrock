// Hotkeys (personal): normalised strings like "Mod+Shift+K", matched by physical key (e.code) so they work in any keyboard layout.
// Commands carry their default in `hotkey`; the user's overrides live in localStorage.
import type { Command } from './appContext.ts'

/** Keys pressed with no modifier that would type text; such hotkeys never fire inside text fields. */
const PRINTABLE = /^([A-Z0-9]|Space|[-=[\];',./`\\])$/
const MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift'] as const
const ALIASES: Record<string, string> = {
  cmd: 'Mod', command: 'Mod', meta: 'Mod', mod: 'Mod', ctrl: 'Mod', control: 'Mod', // one team on Windows: Ctrl and Cmd are the same
  alt: 'Alt', option: 'Alt', shift: 'Shift',
}
const KEY_NAMES: Record<string, string> = {
  esc: 'Escape', escape: 'Escape', enter: 'Enter', return: 'Enter', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete', del: 'Delete',
  insert: 'Insert', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
  plus: '=', minus: '-',
}
const CODES: Record<string, string> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`',
  NumpadEnter: 'Enter', NumpadAdd: '=', NumpadSubtract: '-',
}

/** "ctrl+shift+k" → "Mod+Shift+K"; null when there is no key (only modifiers) or it is empty. */
export function normalizeHotkey(input: string): string | null {
  const parts = input.split('+').map((p) => p.trim())
  // "Mod++" means the plus key
  if (input.trim().endsWith('++')) parts.splice(parts.length - 2, 2, '=')
  const mods = new Set<string>()
  let key = ''
  for (const part of parts) {
    if (!part) continue
    const lower = part.toLowerCase()
    if (ALIASES[lower]) mods.add(ALIASES[lower])
    else if (key) return null // two keys
    else key = KEY_NAMES[lower] ?? (/^f\d{1,2}$/.test(lower) ? lower.toUpperCase() : part.length === 1 ? part.toUpperCase() : part)
  }
  if (!key) return null
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join('+')
}

type KeyLike = { code: string; key?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

/** The hotkey a key press makes, by physical key; null for a lone modifier. */
export function hotkeyFromEvent(e: KeyLike): string | null {
  const code = e.code
  let key: string
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3)
  else if (/^(Digit|Numpad)\d$/.test(code)) key = code.slice(-1)
  else if (CODES[code]) key = CODES[code]
  else if (/^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/.test(code) || !code) return null
  else key = code // F1, Enter, ArrowUp, Escape, Tab, Space, Home…
  const mods = [e.ctrlKey || e.metaKey ? 'Mod' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean)
  return [...mods, key].join('+')
}

/** Overrides: command id → its hotkeys (an empty list removes the default). */
export type Overrides = Record<string, string[]>

/** A command's hotkeys after the user's overrides. */
export function hotkeysOf(command: Pick<Command, 'id' | 'hotkey'>, overrides: Overrides): string[] {
  if (overrides[command.id]) return overrides[command.id]
  const def = command.hotkey ? normalizeHotkey(command.hotkey) : null
  return def ? [def] : []
}

/** Hotkeys used by more than one command: hotkey → command ids. */
export function conflicts(commands: Pick<Command, 'id' | 'hotkey'>[], overrides: Overrides): Map<string, string[]> {
  const byKey = new Map<string, string[]>()
  for (const c of commands) for (const k of hotkeysOf(c, overrides)) byKey.set(k, [...(byKey.get(k) ?? []), c.id])
  return new Map([...byKey].filter(([, ids]) => ids.length > 1))
}

/** The command a key press runs (first one wins on a conflict), or undefined. */
export function findCommand<C extends Pick<Command, 'id' | 'hotkey'>>(e: KeyLike & { target?: unknown }, commands: C[], overrides: Overrides): C | undefined {
  const pressed = hotkeyFromEvent(e)
  if (!pressed) return undefined
  if (PRINTABLE.test(pressed) || /^Shift\+.$/.test(pressed)) {
    const el = e.target as { isContentEditable?: boolean; tagName?: string } | null
    if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return undefined
  }
  return commands.find((c) => hotkeysOf(c, overrides).includes(pressed))
}

/** For display: "Mod+Shift+K" → "Ctrl+Shift+K" (⌘ on macOS). */
export function displayHotkey(hotkey: string, mac = false): string {
  return hotkey.replace(/^Mod(?=\+)/, mac ? '⌘' : 'Ctrl')
}

// ---------- the user's overrides (localStorage) ----------

const KEY = 'bedrock.hotkeys'
const listeners = new Set<() => void>()
let cached: Overrides | null = null

export function getOverrides(): Overrides {
  if (cached) return cached
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    cached = Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((k) => typeof k === 'string')),
    )
  } catch {
    cached = {}
  }
  return cached
}

/** Sets a command's hotkeys; null goes back to the default. */
export function setHotkeys(id: string, keys: string[] | null) {
  const next = { ...getOverrides() }
  if (keys) next[id] = [...new Set(keys)]
  else delete next[id]
  cached = next
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const l of listeners) l()
}

export function subscribeHotkeys(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** For App's keydown handler: the command for this key press under the user's hotkeys. */
export function matchCommand<C extends Pick<Command, 'id' | 'hotkey'>>(e: KeyboardEvent, commands: C[]): C | undefined {
  return findCommand(e, commands, getOverrides())
}
