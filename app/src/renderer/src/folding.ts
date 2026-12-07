// Folding of headings and lists (with its own gutter, so each kind can be switched off) and indentation guides.
import { codeFolding, foldable, foldedRanges, foldEffect, foldState, getIndentUnit, syntaxTree, unfoldEffect } from '@codemirror/language'
import { type EditorState, Facet, type Line, RangeSetBuilder, type StateEffect } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, gutter, GutterMarker, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { Command } from './appContext'
import { tx } from './i18n.ts'

export type FoldOptions = { heading: boolean; indent: boolean }

const options = Facet.define<FoldOptions, FoldOptions>({ combine: (v) => v[0] ?? { heading: false, indent: false } })

const HEADING_NODE = /^(?:ATX|Setext)Heading[1-6]$/

/** What folding the line at `line` hides, if the settings allow folding it. */
export function foldRangeAt(state: EditorState, line: Line) {
  const o = state.facet(options)
  const indent = /^\s*/.exec(line.text)![0].length
  const pos = Math.min(line.from + indent, line.to)
  let heading = false
  for (let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if ((node.name === 'FencedCode' || node.name === 'CodeBlock') && line.from > state.doc.lineAt(node.from).from) return null
    if (node.name === 'Frontmatter') return null
    if (HEADING_NODE.test(node.name)) heading = true
  }
  return (heading ? o.heading : o.indent) ? foldable(state, line.from, line.to) : null
}

type Range = { from: number; to: number }

/** Every foldable range in the document with its nesting depth (0 = outermost). */
function allRanges(state: EditorState) {
  const out: (Range & { depth: number })[] = []
  const ends: number[] = []
  for (let i = 1; i <= state.doc.lines; i++) {
    const r = foldRangeAt(state, state.doc.line(i))
    if (!r) continue
    while (ends.length && r.to > ends[ends.length - 1]) ends.pop()
    out.push({ ...r, depth: ends.length })
    ends.push(r.to)
  }
  return out
}

function folded(state: EditorState, from = 0, to = state.doc.length) {
  const out: Range[] = []
  foldedRanges(state).between(from, to, (f, t) => void out.push({ from: f, to: t }))
  return out
}

const inside = (r: Range, list: Range[]) => list.some((f) => f.from <= r.from && r.to <= f.to)

export function foldAllEffects(state: EditorState): StateEffect<unknown>[] {
  const done = folded(state)
  return allRanges(state).filter((r) => !inside(r, done)).map((r) => foldEffect.of({ from: r.from, to: r.to }))
}

export const unfoldAllEffects = (state: EditorState): StateEffect<unknown>[] => folded(state).map((r) => unfoldEffect.of(r))

/** Folds the deepest level that is still open (each call goes one level up). */
export function foldMoreEffects(state: EditorState): StateEffect<unknown>[] {
  const done = folded(state)
  const open = allRanges(state).filter((r) => !inside(r, done))
  const depth = Math.max(...open.map((r) => r.depth))
  return open.filter((r) => r.depth === depth).map((r) => foldEffect.of({ from: r.from, to: r.to }))
}

/** Unfolds the outermost folds (inner ones stay folded until the next call). */
export function foldLessEffects(state: EditorState): StateEffect<unknown>[] {
  const done = folded(state)
  return done.filter((f) => !done.some((g) => g !== f && g.from <= f.from && f.to <= g.to)).map((r) => unfoldEffect.of(r))
}

/** Toggles fold on the cursor's current line (unfolds if folded, otherwise folds its range). */
export function toggleFoldEffects(state: EditorState): StateEffect<unknown>[] {
  const line = state.doc.lineAt(state.selection.main.head)
  const done = folded(state, line.from, line.to)
  if (done.length) return done.map((r) => unfoldEffect.of(r))
  const range = foldRangeAt(state, line)
  return range ? [foldEffect.of(range)] : []
}

/** Palette commands acting on the active editor. */
export function foldCommands(getView: () => EditorView | null): Command[] {
  const run = (effects: (state: EditorState) => StateEffect<unknown>[]) => () => {
    const view = getView()
    const list = view ? effects(view.state) : []
    if (view && list.length) view.dispatch({ effects: list })
  }
  return [
    { id: 'toggle-fold', label: tx('Свернуть / развернуть текущую строку'), hotkey: 'Mod+Alt+[', run: run(toggleFoldEffects) },
    { id: 'fold-all', label: tx('Свернуть всё'), run: run(foldAllEffects) },
    { id: 'unfold-all', label: tx('Развернуть всё'), run: run(unfoldAllEffects) },
    { id: 'fold-more', label: tx('Свернуть больше'), run: run(foldMoreEffects) },
    { id: 'fold-less', label: tx('Свернуть меньше'), run: run(foldLessEffects) },
  ]
}

class FoldMarker extends GutterMarker {
  readonly open: boolean
  constructor(open: boolean) {
    super()
    this.open = open
  }
  eq(other: FoldMarker) {
    return other.open === this.open
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = this.open ? 'cm-fold-marker' : 'cm-fold-marker folded'
    span.textContent = '›'
    span.title = this.open ? tx('Свернуть') : tx('Развернуть')
    return span
  }
}
const openMarker = new FoldMarker(true)
const closedMarker = new FoldMarker(false)

const foldGutter = gutter({
  class: 'cm-foldGutter',
  lineMarker: (view, block) => (folded(view.state, block.from, block.to).length ? closedMarker : foldRangeAt(view.state, view.state.doc.lineAt(block.from)) ? openMarker : null),
  lineMarkerChange: (u) =>
    u.docChanged || u.viewportChanged || u.startState.field(foldState, false) !== u.state.field(foldState, false) || syntaxTree(u.startState) !== syntaxTree(u.state) || u.startState.facet(options) !== u.state.facet(options),
  initialSpacer: () => openMarker,
  domEventHandlers: {
    click(view, block) {
      const done = folded(view.state, block.from, block.to)
      const range = done.length ? null : foldRangeAt(view.state, view.state.doc.lineAt(block.from))
      if (done.length) view.dispatch({ effects: done.map((r) => unfoldEffect.of(r)) })
      else if (range) view.dispatch({ effects: foldEffect.of(range) })
      return true
    },
  },
})

/** Folding as set up in the settings (nothing when both kinds are off). */
export const folding = (o: FoldOptions) => (o.heading || o.indent ? [options.of(o), codeFolding(), foldGutter] : [])

// --- indentation guides: one bordered span per indent unit, so they line up with proportional fonts too ---

const guide = Decoration.mark({ class: 'cm-indent-guide' })

function guides(view: EditorView) {
  const builder = new RangeSetBuilder<Decoration>()
  const unit = getIndentUnit(view.state)
  const tab = view.state.tabSize
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos)
      let col = 0, start = line.from
      for (let i = 0; i < line.length && (line.text[i] === ' ' || line.text[i] === '\t'); i++) {
        col = line.text[i] === '\t' ? col + tab - (col % tab) : col + 1
        if (col % unit) continue
        builder.add(start, line.from + i + 1, guide)
        start = line.from + i + 1
      }
      pos = line.to + 1
    }
  }
  return builder.finish()
}

export const indentGuides = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = guides(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize || getIndentUnit(u.startState) !== getIndentUnit(u.state)) this.decorations = guides(u.view)
    }
  },
  { decorations: (v) => v.decorations },
)
