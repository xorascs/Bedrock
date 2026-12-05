// Interface language: the Russian text is the key; English comes from i18n.en.ts. Switching reloads the window,
// so strings computed once at load (menus, labels in constants) follow too.
import { EN } from './i18n.en.ts'

export type Lang = 'ru' | 'en'

function stored(): Lang {
  try {
    return globalThis.localStorage?.getItem('bedrock.lang') === 'en' ? 'en' : 'ru'
  } catch {
    return 'ru' // no storage (tests)
  }
}

export const LANG: Lang = stored()

/** The interface text in the user's language; {0}, {1}… are replaced by `args`. */
export function tx(ru: string, ...args: unknown[]): string {
  const s = LANG === 'en' ? (EN[ru] ?? ru) : ru
  return args.length ? s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s
}

/** Dates and numbers in the user's language. */
export const LOCALE = LANG === 'en' ? 'en' : 'ru'

export async function setLanguage(lang: Lang) {
  localStorage.setItem('bedrock.lang', lang)
  await window.bedrock.setPrefs({ lang }) // native menus (spellcheck suggestions)
  await window.bedrock.reload() // location.reload() may keep the old modules, and every label is computed once
}
