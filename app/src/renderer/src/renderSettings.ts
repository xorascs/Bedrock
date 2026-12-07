// Personal rendering settings (this computer only): how properties show, strict line breaks.
// Views that render notes subscribe with onRenderChange and redraw.

export type PropertiesMode = 'visible' | 'hidden' | 'source'
export type NoteTitleSource = 'filename' | 'title' | 'h1' | 'auto'
export type RenderSettings = { propertiesMode: PropertiesMode; strictLineBreaks: boolean; dateFormat: string; noteTitleSource: NoteTitleSource }

const KEY = 'bedrock.render'
export const RENDER_DEFAULTS: RenderSettings = { propertiesMode: 'visible', strictLineBreaks: false, dateFormat: '', noteTitleSource: 'filename' }
const DEFAULTS = RENDER_DEFAULTS

function load(): RenderSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') }
  } catch {
    return { ...DEFAULTS }
  }
}

let current = load()
const listeners = new Set<() => void>()

export const renderSettings = (): RenderSettings => current

export function setRenderSetting<K extends keyof RenderSettings>(key: K, value: RenderSettings[K]) {
  current = { ...current, [key]: value }
  globalThis.localStorage?.setItem(KEY, JSON.stringify(current))
  notifyRender()
}

/** Strict line breaks: a single newline is not a break (CommonMark); off = Obsidian's default, it is. */
export const setStrictLineBreaks = (strict: boolean) => setRenderSetting('strictLineBreaks', strict)

/** Something every rendered note depends on changed (a setting, the vault's property types). */
export function notifyRender() {
  for (const f of listeners) f()
}

export function onRenderChange(f: () => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}
