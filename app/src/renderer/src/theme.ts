import { tx } from './i18n.ts'
// Built-in colour themes and the personal accent colour, as CSS that overrides the variables in styles.css. Pure (tested).

type Vars = Record<string, string>
export type ThemePreset = { id: string; label: string; light: Vars; dark: Vars }

/** '' = the default palette of styles.css ("Frost and slate"). */
export const THEMES: ThemePreset[] = [
  { id: '', label: tx('Иней (по умолчанию)'), light: {}, dark: {} },
  {
    id: 'graphite',
    label: tx('Графит'),
    light: { bg: '#f8f8f7', 'bg-side': '#efefed', 'bg-soft': '#e5e5e2', surface: '#ffffff', text: '#24292e', muted: '#5f6368', faint: '#8c9096', border: '#dddddb', 'border-strong': '#c8c8c5', 'code-bg': '#ececea', accent: '#4a5bd4', 'accent-soft': '#e3e6fa', 'accent-text': '#3646b8' },
    dark: { bg: '#1b1c1e', 'bg-side': '#222326', 'bg-soft': '#2c2d31', surface: '#26272a', text: '#e7e7e5', muted: '#a3a4a8', faint: '#7c7d82', border: '#333438', 'border-strong': '#414247', 'code-bg': '#25262a', accent: '#8b97f0', 'accent-soft': '#2d3157', 'accent-text': '#a7b0f5' },
  },
  {
    id: 'forest',
    label: tx('Лес'),
    light: { bg: '#f6f8f4', 'bg-side': '#ecf1e8', 'bg-soft': '#dfe8da', surface: '#ffffff', text: '#22301f', muted: '#5a6955', faint: '#879483', border: '#d6dfd1', 'border-strong': '#c0ccba', 'code-bg': '#e8eee4', accent: '#3d7a3a', 'accent-soft': '#dcebd9', 'accent-text': '#2f6a2c' },
    dark: { bg: '#141a14', 'bg-side': '#19211a', 'bg-soft': '#243024', surface: '#1c251d', text: '#e4ebe2', muted: '#9fad9b', faint: '#76846f', border: '#2b382b', 'border-strong': '#3a4a39', 'code-bg': '#1b241b', accent: '#7fc77a', 'accent-soft': '#22402a', 'accent-text': '#9bd896' },
  },
  {
    id: 'paper',
    label: tx('Бумага'),
    light: { bg: '#fbf8f1', 'bg-side': '#f3eee2', 'bg-soft': '#e9e2d2', surface: '#fffdf8', text: '#3a3226', muted: '#6e6455', faint: '#998f7f', border: '#e3dccb', 'border-strong': '#d2c8b3', 'code-bg': '#f0eadc', accent: '#a4572a', 'accent-soft': '#f3e2d3', 'accent-text': '#8c4620' },
    dark: { bg: '#1e1b16', 'bg-side': '#25211b', 'bg-soft': '#312b22', surface: '#29241d', text: '#ece4d6', muted: '#b0a594', faint: '#857b6c', border: '#3a3329', 'border-strong': '#4a4235', 'code-bg': '#2a251e', accent: '#e09a6a', 'accent-soft': '#4a3222', 'accent-text': '#ebb088' },
  },
  {
    id: 'dusk',
    label: tx('Сумерки'),
    light: { bg: '#f8f7fb', 'bg-side': '#efedf6', 'bg-soft': '#e4e1ef', surface: '#ffffff', text: '#2a2638', muted: '#625d74', faint: '#8f8aa1', border: '#dedbea', 'border-strong': '#cac6dc', 'code-bg': '#edebf4', accent: '#7651c8', 'accent-soft': '#ebe3fa', 'accent-text': '#6340b3' },
    dark: { bg: '#17151f', 'bg-side': '#1d1a27', 'bg-soft': '#292535', surface: '#211e2c', text: '#e8e5f0', muted: '#a6a0b8', faint: '#7b758d', border: '#302c3d', 'border-strong': '#3f3a4f', 'code-bg': '#221f2d', accent: '#ad93f0', 'accent-soft': '#352a55', 'accent-text': '#c2aef5' },
  },
  {
    id: 'ocean',
    label: tx('Океан'),
    light: { bg: '#f5f8fc', 'bg-side': '#eaf0f8', 'bg-soft': '#dce6f3', surface: '#ffffff', text: '#1b2a3d', muted: '#55657a', faint: '#8492a6', border: '#d6e0ec', 'border-strong': '#bfcde0', 'code-bg': '#e8eef6', accent: '#1f63c9', 'accent-soft': '#dde8f9', 'accent-text': '#1a54ad' },
    dark: { bg: '#0f1726', 'bg-side': '#131d2f', 'bg-soft': '#1d2a40', surface: '#172236', text: '#e3eaf5', muted: '#9dabc0', faint: '#728198', border: '#243248', 'border-strong': '#33445e', 'code-bg': '#162134', accent: '#5e9cf5', 'accent-soft': '#1c3358', 'accent-text': '#86b6f8' },
  },
  {
    id: 'fjord',
    label: tx('Фьорд'),
    light: { bg: '#f4f6f8', 'bg-side': '#e9edf1', 'bg-soft': '#dce2e8', surface: '#fdfdfe', text: '#2b3440', muted: '#5f6b78', faint: '#8b95a1', border: '#d5dbe2', 'border-strong': '#bfc8d1', 'code-bg': '#e6eaef', accent: '#4a7594', 'accent-soft': '#dde7ee', 'accent-text': '#3a6280' },
    dark: { bg: '#1d222a', 'bg-side': '#222831', 'bg-soft': '#2d3440', surface: '#262c36', text: '#e3e7ec', muted: '#a2abb6', faint: '#77818d', border: '#333b47', 'border-strong': '#424b58', 'code-bg': '#262d37', accent: '#88b1cf', 'accent-soft': '#2c3e4f', 'accent-text': '#a5c5dd' },
  },
  {
    id: 'mint',
    label: tx('Мята'),
    light: { bg: '#f4faf8', 'bg-side': '#e8f4f0', 'bg-soft': '#d8ebe4', surface: '#ffffff', text: '#1d332d', muted: '#536b64', faint: '#81958f', border: '#d2e5de', 'border-strong': '#b9d3ca', 'code-bg': '#e4f1ec', accent: '#0f7f62', 'accent-soft': '#d4efe6', 'accent-text': '#0b6a52' },
    dark: { bg: '#101b18', 'bg-side': '#14221e', 'bg-soft': '#1e3029', surface: '#172723', text: '#e1eeea', muted: '#9bb1aa', faint: '#6f857e', border: '#243731', 'border-strong': '#324941', 'code-bg': '#172622', accent: '#4fd1a7', 'accent-soft': '#17402f', 'accent-text': '#7ddfbd' },
  },
  {
    id: 'sand',
    label: tx('Песок'),
    light: { bg: '#fcf9f2', 'bg-side': '#f5efe0', 'bg-soft': '#ece3cd', surface: '#fffdf7', text: '#352d1c', muted: '#6c614b', faint: '#9a8f77', border: '#e7ddc6', 'border-strong': '#d6c8a8', 'code-bg': '#f3ecdb', accent: '#9a6407', 'accent-soft': '#f6e8c8', 'accent-text': '#7d5205' },
    dark: { bg: '#1c1912', 'bg-side': '#231f16', 'bg-soft': '#2f2a1e', surface: '#27231a', text: '#efe7d4', muted: '#b5aa90', faint: '#887e67', border: '#393224', 'border-strong': '#4a4230', 'code-bg': '#28231a', accent: '#e8b14a', 'accent-soft': '#4a3a17', 'accent-text': '#f0c46e' },
  },
  {
    id: 'rose',
    label: tx('Роза'),
    light: { bg: '#fcf6f8', 'bg-side': '#f6eaef', 'bg-soft': '#eedbe3', surface: '#ffffff', text: '#3a2430', muted: '#735a66', faint: '#a08993', border: '#ecdbe2', 'border-strong': '#dcc2cd', 'code-bg': '#f4e8ed', accent: '#b8336a', 'accent-soft': '#f8dfe8', 'accent-text': '#9c2a59' },
    dark: { bg: '#1d1418', 'bg-side': '#24191e', 'bg-soft': '#322329', surface: '#291d23', text: '#f1e4ea', muted: '#b9a0ac', faint: '#8a7280', border: '#3b2a32', 'border-strong': '#4d3742', 'code-bg': '#2a1e24', accent: '#f07aa3', 'accent-soft': '#4f2335', 'accent-text': '#f59dbc' },
  },
  {
    id: 'contrast',
    label: tx('Контраст'),
    light: { bg: '#ffffff', 'bg-side': '#f2f2f2', 'bg-soft': '#e4e4e4', surface: '#ffffff', text: '#000000', muted: '#3d3d3d', faint: '#5c5c5c', border: '#9a9a9a', 'border-strong': '#6b6b6b', 'code-bg': '#f0f0f0', accent: '#0047b3', 'accent-soft': '#dbe6f7', 'accent-text': '#003a94' },
    dark: { bg: '#000000', 'bg-side': '#0d0d0d', 'bg-soft': '#1f1f1f', surface: '#121212', text: '#ffffff', muted: '#d0d0d0', faint: '#a8a8a8', border: '#5c5c5c', 'border-strong': '#8a8a8a', 'code-bg': '#161616', accent: '#66b3ff', 'accent-soft': '#0f2b4d', 'accent-text': '#99ccff' },
  },
]

const HEX = /^#[0-9a-f]{6}$/i

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

function toHex(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(c * 255).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The accent variables for one mode: dark mode lightens the colour, text on light backgrounds darkens it. */
export function accentVars(hex: string, dark: boolean): Vars | null {
  if (!HEX.test(hex)) return null
  const [h, s, l] = toHsl(hex)
  const accent = dark ? toHex(h, s, Math.max(l, 0.62)) : toHex(h, s, Math.min(l, 0.6))
  return {
    accent,
    'accent-text': dark ? toHex(h, s, Math.max(l, 0.74)) : toHex(h, s, Math.min(l, 0.34)),
    'accent-soft': `color-mix(in srgb, ${accent} ${dark ? 24 : 15}%, var(--bg))`,
    'accent-ink': luminance(accent) > 0.4 ? '#10181c' : '#ffffff',
  }
}

const block = (selector: string, vars: Vars) => {
  const body = Object.entries(vars).map(([k, v]) => `--${k}: ${v};`).join(' ')
  return body ? `${selector} { ${body} }\n` : ''
}

/** CSS for the chosen theme and accent ('' = keep the theme's). */
export function themeCss(themeId: string, accent: string): string {
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0]
  const light = { ...theme.light, ...accentVars(accent, false) }
  const dark = { ...theme.dark, ...accentVars(accent, true) }
  return block(":root[data-theme='light']", light) + block(":root[data-theme='dark']", dark)
}

/** Colours of the Windows caption buttons for the theme (they sit on the title bar, which uses --bg-side). */
export function titleBarColours(themeId: string, dark: boolean): { color: string; symbolColor: string } | undefined {
  const vars = (THEMES.find((t) => t.id === themeId) ?? THEMES[0])[dark ? 'dark' : 'light']
  return vars['bg-side'] && vars.muted ? { color: vars['bg-side'], symbolColor: vars.muted } : undefined
}

/** The default palette of styles.css, for previews (THEMES[0] adds nothing to it). */
const DEFAULTS: Record<'light' | 'dark', Vars> = {
  light: { bg: '#f7f9fa', 'bg-side': '#eef2f4', surface: '#ffffff', text: '#1f3038', muted: '#5d6b72', border: '#d9e1e5', accent: '#0d7480' },
  dark: { bg: '#131d22', 'bg-side': '#18242a', surface: '#1c2a31', text: '#e6edf0', muted: '#9ea9ae', border: '#2a3a42', accent: '#4cc2cd' },
}

/** Colours for a theme's preview card in the given mode (with the personal accent, when set). */
export function themePreview(themeId: string, dark: boolean, accent = ''): Vars {
  const mode = dark ? 'dark' : 'light'
  const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0]
  return { ...DEFAULTS[mode], ...theme[mode], ...(accentVars(accent, dark) ?? {}) }
}
