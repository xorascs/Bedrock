// Slash commands: "/" at a line start or after a space lists the palette commands.
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { Command } from './appContext'

export function slashCompletion(commands: () => Command[]) {
  return (cx: CompletionContext): CompletionResult | null => {
    const typed = cx.matchBefore(/\/[^\s/]*$/)
    if (!typed || cx.state.readOnly) return null
    const before = cx.state.sliceDoc(typed.from - 1, typed.from)
    if (typed.from > cx.state.doc.lineAt(typed.from).from && !/\s/.test(before)) return null
    const options: Completion[] = commands().map((c) => ({
      label: c.label,
      detail: c.hotkey,
      type: 'keyword',
      apply: (view, _c, _from, to) => {
        view.dispatch({ changes: { from: typed.from, to } }) // drop the typed "/query"
        c.run()
      },
    }))
    return { from: typed.from + 1, options, validFor: /^[^\n/]*$/ } // spaces keep filtering: labels have several words
  }
}
