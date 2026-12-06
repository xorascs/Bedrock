// The Markdown parser's Obsidian additions (==highlight==, [[wikilinks]], #tags, %%comments%%, $math$, footnotes). Pure.
import type { MarkdownConfig } from '@lezer/markdown'
import { findInlineMath } from './math'


const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\xA1‐-‧]/
const HIGHLIGHT = { resolve: 'Highlight', mark: 'HighlightMark' }

export const obsidianSyntax: MarkdownConfig = {
  defineNodes: ['Highlight', 'HighlightMark', 'WikiLink', 'WikiLinkMark', 'ObsTag', 'ObsComment', 'BlockComment', 'InlineMath', 'BlockMath', 'FootnoteRef', 'InlineFootnote'],
  // order matters: a parser placed `before` another must come after it here (Lezer resolves names as it goes)
  parseBlock: [
    {
      name: 'BlockMath', // $$ … $$ on their own lines; like a code fence, unclosed runs to the end
      before: 'FencedCode',
      parse(cx, line) {
        if (!line.text.slice(line.pos).startsWith('$$')) return false
        const from = cx.lineStart + line.pos
        const rest = line.text.slice(line.pos + 2).trimEnd()
        let to = cx.lineStart + line.text.length
        if (!(rest.length >= 2 && rest.endsWith('$$'))) {
          while (cx.nextLine()) {
            to = cx.lineStart + line.text.length
            if (line.text.trimEnd().endsWith('$$')) break
          }
        }
        cx.nextLine()
        cx.addElement(cx.elt('BlockMath', from, to))
        return true
      },
    },
    {
      name: 'BlockComment', // %% … %% spanning multiple lines / paragraphs
      before: 'BlockMath',
      parse(cx, line) {
        if (!line.text.slice(line.pos).startsWith('%%')) return false
        if (line.text.indexOf('%%', line.pos + 2) >= 0) return false
        const from = cx.lineStart + line.pos
        let to = cx.lineStart + line.text.length
        while (cx.nextLine()) {
          to = cx.lineStart + line.text.length
          if (line.text.includes('%%')) break
        }
        cx.nextLine()
        cx.addElement(cx.elt('BlockComment', from, to))
        return true
      },
    },
  ],
  parseInline: [
    {
      name: 'InlineMath', // $x$ and $$x$$ within a line
      before: 'Escape',
      parse(cx, next, pos) {
        if (next !== 36) return -1
        const m = findInlineMath(cx.slice(pos, cx.end), 0)
        return m ? cx.addElement(cx.elt('InlineMath', pos, pos + m.to)) : -1
      },
    },
    {
      name: 'Highlight', // ==text==, same rules as GFM ~~strikethrough~~
      after: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1
        const before = cx.slice(pos - 1, pos)
        const after = cx.slice(pos + 2, pos + 3)
        const sBefore = /\s|^$/.test(before)
        const sAfter = /\s|^$/.test(after)
        const pBefore = PUNCTUATION.test(before)
        const pAfter = PUNCTUATION.test(after)
        return cx.addDelimiter(HIGHLIGHT, pos, pos + 2, !sAfter && (!pAfter || sBefore || pBefore), !sBefore && (!pBefore || sAfter || pAfter))
      },
    },
    {
      name: 'Footnote', // [^id] (reference or definition label) and ^[inline footnote]
      before: 'Link',
      parse(cx, next, pos) {
        if (next === 91 && cx.char(pos + 1) === 94) {
          const m = /^\[\^[^\]\s]+\]/.exec(cx.slice(pos, cx.end))
          return m ? cx.addElement(cx.elt('FootnoteRef', pos, pos + m[0].length)) : -1
        }
        if (next !== 94 || cx.char(pos + 1) !== 91) return -1
        let depth = 0
        for (let i = pos + 1; i < cx.end; i++) {
          const c = cx.char(i)
          if (c === 91) depth++
          else if (c === 93 && --depth === 0) return cx.addElement(cx.elt('InlineFootnote', pos, i + 1))
        }
        return -1
      },
    },
    {
      name: 'WikiLink', // [[target|alias]] and ![[embed]]
      before: 'Link',
      parse(cx, next, pos) {
        const open = pos + (next === 33 ? 1 : 0)
        if (cx.char(open) !== 91 || cx.char(open + 1) !== 91) return -1
        for (let i = open + 2; i < cx.end - 1; i++) {
          if (cx.char(i) === 10) return -1
          if (cx.char(i) === 93 && cx.char(i + 1) === 93) {
            return cx.addElement(cx.elt('WikiLink', pos, i + 2, [cx.elt('WikiLinkMark', pos, open + 2), cx.elt('WikiLinkMark', i, i + 2)]))
          }
        }
        return -1
      },
    },
    {
      name: 'ObsTag', // #tag, #nested/tag
      parse(cx, next, pos) {
        if (next !== 35 || (pos > cx.offset && !/\s/.test(cx.slice(pos - 1, pos)))) return -1
        const m = /^#([\p{L}\p{N}_\-/]+)/u.exec(cx.slice(pos, cx.end))
        if (!m || /^\d+$/.test(m[1])) return -1
        return cx.addElement(cx.elt('ObsTag', pos, pos + m[0].length))
      },
    },
    {
      name: 'ObsComment', // %%hidden%%
      before: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 37 || cx.char(pos + 1) !== 37) return -1
        const close = cx.slice(pos + 2, cx.end).indexOf('%%')
        return close < 0 ? -1 : cx.addElement(cx.elt('ObsComment', pos, pos + close + 4))
      },
    },
  ],
}
