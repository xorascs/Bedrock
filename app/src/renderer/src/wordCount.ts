// Word and character counts for the status bar, as Obsidian counts them: frontmatter left out, each Chinese or
// Japanese character is a word, a run of punctuation is not.
import { readFrontmatter } from './properties.ts'

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}'
const TOKENS = new RegExp(`[${CJK}]|[^\\s${CJK}]+`, 'gu')

const body = (text: string) => text.slice(readFrontmatter(text)?.end ?? 0)

export function countWords(text: string): number {
  return (body(text).match(TOKENS) ?? []).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/** Characters (code points) without line breaks. */
export function countCharacters(text: string): number {
  return [...body(text).replace(/\r?\n/g, '')].length
}
