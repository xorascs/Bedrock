// Note composer text logic: merging one note into another and the template for merged or extracted text.
import { applyTemplateProperties as mergeProperties, readFrontmatter } from './properties.ts'

export type ExtractMode = 'link' | 'embed' | 'none'
export type ComposerVars = { content: string; fromTitle: string; newTitle: string }

/** {{content}} {{fromTitle}} {{newTitle}}; an empty template means the content as it is. */
export function fillComposerTemplate(template: string, vars: ComposerVars): string {
  if (!template.trim()) return vars.content
  return template.replace(/\{\{\s*(content|fromTitle|newTitle)\s*\}\}/g, (_, k: keyof ComposerVars) => vars[k])
}

/** `target` with `source` added at its end or start (after the frontmatter); the source's properties are merged in. */
export function mergeInto(target: string, source: string, where: 'append' | 'prepend', template: string, vars: Omit<ComposerVars, 'content'>): string {
  const { noteText, body } = mergeProperties(target, source)
  const content = fillComposerTemplate(template, { ...vars, content: body.trim() })
  const end = readFrontmatter(noteText)?.end ?? 0
  const head = noteText.slice(0, end)
  const rest = noteText.slice(end)
  if (!rest.trim()) return `${head}${content}\n`
  return where === 'append' ? `${noteText.trimEnd()}\n\n${content}\n` : `${head}${content}\n\n${rest.replace(/^\n+/, '')}`
}

/** What replaces extracted text in the source note. */
export function extractReplacement(mode: ExtractMode, linkName: string): string {
  return mode === 'link' ? `[[${linkName}]]` : mode === 'embed' ? `![[${linkName}]]` : ''
}
