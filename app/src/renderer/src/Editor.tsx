import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { yamlFrontmatter } from '@codemirror/lang-yaml'
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension, Prec } from '@codemirror/state'
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { vim } from '@replit/codemirror-vim'
import { useEffect, useRef } from 'react'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { Command } from './appContext'
import { type EditorSettings, useEditorSettings } from './editorSettings'
import { folding, indentGuides } from './folding'
import { attachmentDrop, followLinks, formattingKeymap, type LinkHost, livePreview, markdownCompletions, noteCssClasses, obsidianSyntax, refreshPreview } from './livePreview'
import { htmlPaste } from './paste'
import { readFrontmatter } from './properties'
import { commentButton, comments, mentionCompletion } from './collabEditor'
import { onPluginEditorExtensions, pluginEditorExtensions } from './plugins'
import { createSearchPanel } from './searchPanel'
import { slashCompletion } from './slash'
import { markdownPairs, smartListKeymap } from './smartLists'
import { MOBILE_MAX_WIDTH } from './mobile'
import './editor-extra.css'
import { tx } from './i18n.ts'

// Markdown tokens stay quiet (Live Preview styles them); code inside fences gets colours.
export const highlightStyle = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator, t.url], color: 'var(--muted)' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.tagName], color: 'var(--code-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--code-function)' },
  { tag: [t.typeName, t.className], color: 'var(--code-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--code-property)' },
])

// The search panel in Russian (CodeMirror looks up its labels through state phrases).
const PHRASES = EditorState.phrases.of({
  Find: tx('Найти'),
  Replace: tx('Заменить на'),
  next: tx('далее'),
  previous: tx('назад'),
  all: tx('все'),
  'match case': tx('с учётом регистра'),
  regexp: tx('регулярное выражение'),
  'by word': tx('целое слово'),
  replace: tx('заменить'),
  'replace all': tx('заменить все'),
  close: tx('закрыть'),
  'current match': tx('текущее совпадение'),
  'on line': tx('на строке'),
  'Go to line': tx('Перейти к строке'),
  go: tx('перейти'),
})

/** Ctrl+H, as in Obsidian: the search panel with the cursor in the "replace with" field. */
const openReplace = (view: EditorView) => {
  openSearchPanel(view) // the panel is in the DOM once this returns
  view.dom.querySelector('.cm-search')?.dispatchEvent(new Event('bedrock:open-replace'))


  return true
}

/** Everything that follows settings, mode and read-only: swapped in place, so undo history and cursors survive. */
function configure(s: EditorSettings, live: boolean, readOnly: boolean, host: LinkHost, commands: () => Command[], doc: Y.Doc, awareness: Awareness): Extension {
  return [
    noteCssClasses,
    comments(doc), // colleagues' comment highlights, also for read-only users
    s.vim ? Prec.highest(vim()) : [],
    EditorState.tabSize.of(s.tabWidth),
    indentUnit.of(s.useTabs ? '\t' : ' '.repeat(s.tabWidth)),
    EditorView.contentAttributes.of({ spellcheck: String(s.spellcheck), dir: s.rtl ? 'rtl' : 'ltr' }),
    s.lineNumbers ? lineNumbers() : [],
    folding({ heading: s.foldHeading, indent: s.foldIndent }),
    s.indentGuides ? indentGuides : [],
    live ? livePreview(host) : [],
    followLinks(host, live),
    readOnly
      ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
      : [
          // before the smart-list keymap, so Enter picks a completion while the list is open
          autocompletion({ override: [...markdownCompletions(host), slashCompletion(commands), mentionCompletion(doc, awareness)] }),
          commentButton,
          s.smartLists ? Prec.highest(keymap.of(smartListKeymap)) : [],
          s.autoPairMarkdown ? Prec.high(markdownPairs) : [],
          s.autoPairBrackets ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
          s.convertHtml ? htmlPaste() : [],
          keymap.of([...formattingKeymap, indentWithTab]),
          attachmentDrop(host),
        ],
  ]
}

type Props = {
  id: string
  doc: Y.Doc
  awareness: Awareness
  mode: 'live' | 'source'
  host: LinkHost
  /** Changes when notes are added/renamed, so links re-check whether their target exists. */
  notesKey: string
  /** Gets the editor once created (and null when it goes away), e.g. to jump to a heading. */
  onView?: (view: EditorView | null) => void
  /** Commands offered after "/" (the palette's list). */
  commands?: () => Command[]
  /** Shows the text without letting the user change it (colleagues' edits still arrive). */
  readOnly?: boolean
  /** Extra classes on the editor root, e.g. from the note's `cssclasses`. */
  cssClasses?: string[]
}

/** Markdown editor bound to a shared Y.Text, with colleagues' cursors. */
export function Editor({ id, doc, awareness, mode, host, notesKey, onView, commands, readOnly = false, cssClasses }: Props) {
  const parent = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const settings = useEditorSettings()
  const config = useRef(new Compartment())
  const pluginExts = useRef(new Compartment()) // team plugins' editor extensions (Settings → Плагины)
  const builtWith = useRef<unknown[]>([])
  const commandsRef = useRef(commands)
  commandsRef.current = commands
  const getCommands = () => commandsRef.current?.() ?? []

  useEffect(() => {
    const ytext = doc.getText('text')
    // Undo only our own edits, never a colleague's (CodeMirror's own history would undo theirs too).
    const undoManager = new Y.UndoManager(ytext)
    const text = ytext.toString()
    builtWith.current = [settings, mode, readOnly]
    view.current = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: text,
        selection: { anchor: readFrontmatter(text)?.end ?? 0 }, // start below the properties
        extensions: [
          highlightSpecialChars(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
          indentOnInput(),
          syntaxHighlighting(highlightStyle),
          bracketMatching(),
          rectangularSelection({ eventFilter: (e) => (e.altKey && e.shiftKey && e.button === 0) || e.button === 1 }),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true, createPanel: createSearchPanel }),
          PHRASES,
          // before the default keymap: Mod-i is italic here, not "select parent syntax"
          config.current.of(configure(settings, mode === 'live', readOnly, host, getCommands, doc, awareness)),
          pluginExts.current.of(pluginEditorExtensions()),
          keymap.of([{ key: 'Mod-h', run: openReplace }, ...yUndoManagerKeymap, ...defaultKeymap, ...searchKeymap]),
          yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [obsidianSyntax] }) }),
          EditorView.lineWrapping,
          yCollab(ytext, awareness, { undoManager }),
        ],
      }),
    })
    awareness.setLocalStateField('doc', id)
    if (settings.alwaysFocus && window.innerWidth > MOBILE_MAX_WIDTH) view.current.focus()
    onView?.(view.current)
    return () => {
      onView?.(null)
      awareness.setLocalStateField('doc', null)
      view.current?.destroy()
      view.current = null
      undoManager.destroy()
    }
  }, [id, doc, awareness, host, onView]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const key = [settings, mode, readOnly]
    if (!view.current || key.every((k, i) => k === builtWith.current[i])) return
    builtWith.current = key
    view.current.dispatch({ effects: config.current.reconfigure(configure(settings, mode === 'live', readOnly, host, getCommands, doc, awareness)) })
  }, [settings, mode, readOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      onPluginEditorExtensions(() => {
        try {
          view.current?.dispatch({ effects: pluginExts.current.reconfigure(pluginEditorExtensions()) })
        } catch (e) {
          console.error('Bedrock: plugin editor extension', e) // a bad plugin must not break the editor
        }
      }),
    [],
  )

  useEffect(() => {
    if (view.current) refreshPreview(view.current)
  }, [notesKey])

  return <div className={['editor', mode === 'live' ? 'live' : 'source', ...(cssClasses ?? [])].join(' ')} ref={parent} />
}
