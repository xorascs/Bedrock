import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SearchQuery } from '@codemirror/search'
import { countMatches } from '../src/renderer/src/searchPanel.ts'
import { CompletionContext } from '@codemirror/autocomplete'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { codeFolding, ensureSyntaxTree, foldedRanges, indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState, type Extension, type StateCommand } from '@codemirror/state'
import { foldAllEffects, foldLessEffects, foldMoreEffects, folding, toggleFoldEffects, unfoldAllEffects } from '../src/renderer/src/folding.ts'
import { htmlToMarkdown } from '../src/renderer/src/paste.ts'
import { slashCompletion } from '../src/renderer/src/slash.ts'
import { autoPairMarkdown, indentListItem, insertChildItem, moveItemDown, moveItemUp, outdentListItem, wrapSelection } from '../src/renderer/src/smartLists.ts'

/** `|` marks the cursor. */
function make(text: string, extensions: Extension = []) {
  const at = text.indexOf('|')
  return EditorState.create({ doc: text.replace('|', ''), selection: { anchor: at < 0 ? 0 : at }, extensions: [indentUnit.of('  '), extensions] })
}

function run(cmd: StateCommand, text: string) {
  let state = make(text)
  const handled = cmd({ state, dispatch: (tr) => (state = tr.state) })
  const head = state.selection.main.head
  return { handled, text: state.doc.sliceString(0, head) + '|' + state.doc.sliceString(head) }
}

test('moving an item takes its children along', () => {
  const doc = '- a\n  - a1\n- b|\n  - b1\n- c'
  assert.equal(run(moveItemUp, doc).text, '- b|\n  - b1\n- a\n  - a1\n- c')
  assert.equal(run(moveItemDown, doc).text, '- a\n  - a1\n- c\n- b|\n  - b1')
  assert.equal(run(moveItemUp, 'text|').handled, false) // not a list: the default command runs
})

test('Enter on an item with children starts a first child', () => {
  assert.equal(run(insertChildItem, '- a|\n  - [x] a1').text, '- a\n  - [ ] |\n  - [x] a1')
  assert.equal(run(insertChildItem, '- a|\n- b').handled, false) // no children: CommonMark continuation
  assert.equal(run(insertChildItem, '- a\n  - a1|').handled, false)
})

test('Tab and Shift+Tab move the item with its children', () => {
  assert.equal(run(indentListItem, '- a\n- b|\n  - b1\n- c').text, '- a\n  - b|\n    - b1\n- c')
  assert.equal(run(outdentListItem, '- a\n  - b|\n    - b1').text, '- a\n- b|\n  - b1')
  assert.equal(run(indentListItem, 'plain|').handled, false)
})

test('Markdown characters wrap the selection', () => {
  const state = EditorState.create({ doc: 'say hi', selection: EditorSelection.single(4, 6) })
  const next = state.update(wrapSelection(state, '=')!).state
  assert.equal(next.doc.toString(), 'say =hi=')
  assert.deepEqual([next.selection.main.from, next.selection.main.to], [5, 7])
  assert.equal(wrapSelection(EditorState.create({ doc: 'x' }), '*'), null)
})

test('fold more / less go level by level, fold all and unfold all', () => {
  const doc = '# A\ntext\n## B\nmore\n- x\n  - y\n- z'
  let state = make(doc, [markdown({ base: markdownLanguage }), codeFolding(), folding({ heading: true, indent: true })])
  ensureSyntaxTree(state, state.doc.length, 5000)
  const apply = (effects: ReturnType<typeof foldAllEffects>) => (state = state.update({ effects }).state)
  const folded = () => {
    const out: string[] = []
    foldedRanges(state).between(0, state.doc.length, (from, to) => void out.push(state.doc.sliceString(from, to)))
    return out
  }
  apply(foldMoreEffects(state))
  assert.deepEqual(folded(), ['\n  - y']) // the deepest: list item x
  apply(foldMoreEffects(state))
  assert.equal(folded().length, 2) // B folded around it (x stays folded inside)
  assert.ok(folded()[0].startsWith('\nmore'))
  apply(foldLessEffects(state))
  assert.deepEqual(folded(), ['\n  - y'])
  apply(unfoldAllEffects(state))
  assert.deepEqual(folded(), [])
  apply(foldAllEffects(state))
  assert.equal(folded().length, 3)

  const headingsOnly = make(doc, [markdown({ base: markdownLanguage }), codeFolding(), folding({ heading: true, indent: false })])
  ensureSyntaxTree(headingsOnly, headingsOnly.doc.length, 5000)
  assert.equal(foldAllEffects(headingsOnly).length, 2)
})

test('pasted HTML becomes Markdown', () => {
  const html = '<h2>Title</h2><p><b>bold</b> <del>old</del> <mark>hi</mark></p><ul><li><input type="checkbox" checked> done</li></ul>'
  assert.equal(htmlToMarkdown(html), '## Title\n\n**bold** ~~old~~ ==hi==\n\n- [x] done')
  const table = '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>x|y</td></tr></tbody></table>'
  assert.equal(htmlToMarkdown(table), '| A | B |\n| --- | --- |\n| 1 | x\\|y |')
})

test('slash commands open at a line start or after a space', () => {
  const source = slashCompletion(() => [{ id: 'x', label: 'Свернуть всё', run: () => {} }])
  const at = (text: string) => source(new CompletionContext(EditorState.create({ doc: text }), text.length, false))
  assert.equal(at('/св')?.from, 1)
  assert.equal(at('word /')?.options.length, 1)
  assert.equal(at('a/b'), null)
  assert.equal(at('https://x'), null)
})

test('pasted lists keep Obsidian spacing and numbering', () => {
  assert.equal(htmlToMarkdown('<ol start="3"><li>a<ul><li>b</li></ul></li><li>c</li></ol>'), '3. a\n   - b\n4. c')
})

test('search panel match counter tracks total, active match, flags, and invalid regex', () => {
  const doc = 'Alpha alpha ALPHA beta'
  const state = EditorState.create({ doc, selection: { anchor: 6, head: 11 } })
  assert.deepEqual(countMatches(state, new SearchQuery({ search: 'alpha' })), { current: 2, total: 3, capped: false })
  assert.deepEqual(countMatches(state, new SearchQuery({ search: 'alpha', caseSensitive: true })), { current: 1, total: 1, capped: false })
  assert.deepEqual(countMatches(state, new SearchQuery({ search: 'alp', wholeWord: true })), { current: 0, total: 0, capped: false })
  assert.deepEqual(countMatches(state, new SearchQuery({ search: '[invalid', regexp: true })), { current: 0, total: 0, capped: false })
})

test('auto-pair Markdown on empty cursor and toggle fold on current line', () => {
  const s1 = EditorState.create({ doc: 'hi ', selection: { anchor: 3 } })
  const r1 = s1.update(autoPairMarkdown(s1, '$')!).state
  assert.equal(r1.doc.toString(), 'hi $$')
  assert.equal(r1.selection.main.head, 4)
  // doubling inside empty pair $|$ -> $$|$$
  const r2 = r1.update(autoPairMarkdown(r1, '$')!).state
  assert.equal(r2.doc.toString(), 'hi $$$$')
  assert.equal(r2.selection.main.head, 5)
  // skip-over closing delimiter
  const s3 = EditorState.create({ doc: '*word*', selection: { anchor: 5 } })
  const r3 = s3.update(autoPairMarkdown(s3, '*')!).state
  assert.equal(r3.doc.toString(), '*word*')
  assert.equal(r3.selection.main.head, 6)

  const doc = '# A|\ntext\n# B\nmore'
  let st = make(doc, [markdown({ base: markdownLanguage }), codeFolding(), folding({ heading: true, indent: true })])
  ensureSyntaxTree(st, st.doc.length, 5000)
  st = st.update({ effects: toggleFoldEffects(st) }).state
  let count = 0
  foldedRanges(st).between(0, st.doc.length, () => void count++)
  assert.equal(count, 1)
  st = st.update({ effects: toggleFoldEffects(st) }).state
  count = 0
  foldedRanges(st).between(0, st.doc.length, () => void count++)
  assert.equal(count, 0)
})

test('the editor markdown parser with Obsidian syntax builds (block parsers are ordered) and parses %%, $$', async () => {
  const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown')
  const { EditorState } = await import('@codemirror/state')
  const { syntaxTree } = await import('@codemirror/language')
  const { obsidianSyntax } = await import('../src/renderer/src/obsidianSyntax.ts')
  const state = EditorState.create({ doc: 'a\n\n%%\nhidden\n%%\n\n$$\nx^2\n$$\n', extensions: markdown({ base: markdownLanguage, extensions: [obsidianSyntax] }) })
  const names = new Set<string>()
  syntaxTree(state).iterate({ enter: (n) => void names.add(n.name) })
  assert.ok(names.has('BlockComment') && names.has('BlockMath'), [...names].join(','))
})

test('folding ignores # headings and lines inside FencedCode and YAML frontmatter', async () => {
  const { languages } = await import('@codemirror/language-data')
  const { yamlFrontmatter } = await import('@codemirror/lang-yaml')
  const { foldRangeAt } = await import('../src/renderer/src/folding.ts')
  await languages.find((l) => l.name === 'Markdown')!.load()
  await languages.find((l) => l.name === 'Python')!.load()

  const doc = [
    '---',
    '# yaml comment',
    'title: demo',
    '---',
    '# Real heading',
    '```markdown',
    '# Fake heading',
    'body',
    '```',
    '```python',
    '# python comment',
    'def foo():',
    '  return 1',
    '```',
    'after',
  ].join('\n')

  const baseExt = [yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages }) }), codeFolding()]
  const both = make(doc, [...baseExt, folding({ heading: true, indent: true })])
  ensureSyntaxTree(both, both.doc.length, 5000)
  // Real heading folds; opening fences fold under indent; nothing inside frontmatter or fenced code folds.
  assert.ok(foldRangeAt(both, both.doc.line(5))) // # Real heading
  assert.equal(foldRangeAt(both, both.doc.line(2)), null) // # yaml comment
  assert.ok(foldRangeAt(both, both.doc.line(6))) // ```markdown opening line
  assert.equal(foldRangeAt(both, both.doc.line(7)), null) // # Fake heading inside ```markdown
  assert.ok(foldRangeAt(both, both.doc.line(10))) // ```python opening line
  assert.equal(foldRangeAt(both, both.doc.line(11)), null) // # python comment
  assert.equal(foldRangeAt(both, both.doc.line(12)), null) // def foo(): inside ```python

  const headingsOnly = make(doc, [...baseExt, folding({ heading: true, indent: false })])
  ensureSyntaxTree(headingsOnly, headingsOnly.doc.length, 5000)
  assert.equal(foldAllEffects(headingsOnly).length, 1) // only # Real heading, never # Fake heading or fences
})

test('cleanCopyElement strips theme styles, classes and UI chrome while preserving semantic HTML', async () => {
  const { createRequire } = await import('node:module')
  const domino = createRequire(import.meta.url)('@mixmark-io/domino') as { createDocument: (html: string) => Document }
  const { cleanCopyElement } = await import('../src/renderer/src/paste.ts')
  const doc = domino.createDocument(`
    <div id="box">
      <h2 class="has-fold" style="color: rgb(230, 237, 240); background-color: rgb(22, 33, 39);">
        <button class="reader-fold"><svg></svg></button>Heading
      </h2>
      <p style="background: #162127; color: #e6edf0;">
        <a class="internal-link" data-target="Note">Note</a>
        <a href="https://example.com" class="ext" style="color: #4cc2cd;">Link</a>
        <a href="javascript:alert(1)">Bad</a>
      </p>
      <ul>
        <li class="task-item is-checked" data-line="4"><input type="checkbox" class="task-checkbox" data-task="x">Done</li>
      </ul>
      <pre class="has-copy" style="background: #1c2a31;"><code class="language-js"><span class="tok-keyword" style="color: #79b8ff;">const</span> x = 1</code><button class="code-copy-btn">copy</button></pre>
      <table><tr><th style="text-align: right; background: #18242a;" data-col="0">Num</th></tr></table>
      <span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html" aria-hidden="true">x</span></span>
    </div>
  `)
  const box = doc.getElementById('box')! as unknown as HTMLElement
  const cb = box.querySelector('input[type="checkbox"]') as unknown as HTMLInputElement
  cb.checked = true
  cleanCopyElement(box)
  const out = box.innerHTML
  assert.doesNotMatch(out, /background|rgb\(|class=|data-|reader-fold|code-copy-btn|katex-html|javascript:/i)
  assert.match(out, /<h2>\s*Heading\s*<\/h2>/)
  assert.match(out, /<a href="https:\/\/example\.com">Link<\/a>/)
  assert.match(out, /Note/)
  assert.match(out, /<input type="checkbox" checked="">/)
  assert.match(out, /<pre><code>const x = 1<\/code><\/pre>/)
  assert.match(out, /<th style="text-align:right">Num<\/th>/)
  assert.match(out, /<math><mi>x<\/mi><\/math>/)
})
