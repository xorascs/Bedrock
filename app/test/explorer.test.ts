import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  allFolders,
  ancestors,
  attachmentFolderFor,
  buildTree,
  excludedMatcher,
  linkText,
  newNoteFolder,
  outermost,
  pathFilter,
  rangeKeys,
  relativePath,
  shouldRecordEdit,
  sortFiles,
  visibleKeys,
} from '../src/renderer/src/fileOps.ts'
import { bookmarkKey, bookmarkTree, groupMembers, isInGroup, lineBookmark, type Bookmark } from '../src/renderer/src/bookmarkModel.ts'

const files = [
  { id: 'a', path: 'Notes/b.md' },
  { id: 'b', path: 'Notes/A 10.md' },
  { id: 'c', path: 'Notes/A 2.md' },
  { id: 'd', path: 'root.md' },
  { id: 'e', path: 'Img/pic.png' },
]

test('tree keeps empty folders and sorts naturally', () => {
  const root = buildTree(files, ['Empty/', 'Notes/Sub/'])
  assert.deepEqual([...root.folders.keys()].sort(), ['Empty', 'Img', 'Notes'])
  assert.ok(root.folders.get('Notes')!.folders.has('Sub'))
  assert.deepEqual(sortFiles(root.folders.get('Notes')!.files, 'name-asc', {}).map((f) => f.id), ['c', 'b', 'a'])
  assert.deepEqual(sortFiles(root.folders.get('Notes')!.files, 'name-desc', {}).map((f) => f.id), ['a', 'b', 'c'])
  const stats = { 'Notes/b.md': { ctime: 1, mtime: 30, size: 0 }, 'Notes/A 10.md': { ctime: 2, mtime: 10, size: 0 }, 'Notes/A 2.md': { ctime: 3, mtime: 20, size: 0 } }
  assert.deepEqual(sortFiles(root.folders.get('Notes')!.files, 'mtime-new', stats).map((f) => f.id), ['a', 'c', 'b'])
  assert.deepEqual(sortFiles(root.folders.get('Notes')!.files, 'ctime-old', stats).map((f) => f.id), ['a', 'b', 'c'])
  assert.deepEqual([...allFolders(files, ['X/Y/'])].sort(), ['Img/', 'Notes/', 'X/', 'X/Y/'])
})

test('visible order and shift ranges skip collapsed folders', () => {
  const root = buildTree(files, ['Empty/'])
  const order = visibleKeys(root, (p) => p !== 'Notes/', 'name-asc', {})
  assert.deepEqual(order, ['Empty/', 'Img/', 'e', 'Notes/', 'd'])
  assert.deepEqual(rangeKeys(order, 'd', 'Img/'), ['Img/', 'e', 'Notes/', 'd'])
  assert.deepEqual(rangeKeys(order, 'zzz', 'e'), ['e'])
})

test('ancestors and outermost', () => {
  assert.deepEqual(ancestors('A/B/c.md'), ['A/', 'A/B/'])
  assert.deepEqual(ancestors('A/B/'), ['A/'])
  assert.deepEqual(ancestors('c.md'), [])
  assert.deepEqual(outermost(['A/', 'A/x.md', 'A/B/', 'C/y.md'], (p) => p), ['A/', 'C/y.md'])
})

test('path filter with exclusions', () => {
  const f = pathFilter('notes -a ')!
  assert.equal(f('Notes/b.md'), true)
  assert.equal(f('Notes/A 2.md'), false)
  assert.equal(f('root.md'), false)
  assert.equal(pathFilter('  - '), null)
})

test('excluded files: prefixes, globs, regex', () => {
  const ex = excludedMatcher('Archive/\n*.pdf\nOld/**/draft*.md\n/^tmp-/\n/[bad/')
  assert.equal(ex('Archive/x.md'), true)
  assert.equal(ex('archive/x.md'), true)
  assert.equal(ex('Archived.md'), false)
  assert.equal(ex('a/b/doc.pdf'), true)
  assert.equal(ex('Old/x/y/draft 1.md'), true)
  assert.equal(ex('Old/x/final.md'), false)
  assert.equal(ex('tmp-1.md'), true)
  assert.equal(ex('Notes/b.md'), false)
  assert.equal(excludedMatcher('')('a.md'), false)
})

test('link text: shortest, relative, absolute; wiki or markdown', () => {
  const all = [...files, { id: 'f', path: 'Other/b.md' }]
  const wiki = (linkFormat: string) => ({ linkFormat, useWikilinks: '1' })
  assert.equal(linkText('root.md', 'Notes/b.md', all, wiki('shortest')), '[[root]]')
  assert.equal(linkText('Notes/b.md', 'root.md', all, wiki('shortest')), '[[Notes/b]]') // name taken twice
  assert.equal(linkText('Img/pic.png', 'root.md', all, wiki('shortest')), '[[pic.png]]')
  assert.equal(linkText('Img/pic.png', 'Notes/b.md', all, wiki('relative')), '[[../Img/pic.png]]')
  assert.equal(linkText('Notes/A 2.md', 'Notes/b.md', all, wiki('relative')), '[[A 2]]')
  assert.equal(linkText('Notes/A 2.md', 'root.md', all, wiki('absolute')), '[[Notes/A 2]]')
  assert.equal(linkText('Notes/A 2.md', 'Img/x.md', all, { linkFormat: 'relative', useWikilinks: '' }), '[A 2](../Notes/A%202.md)')
  assert.equal(linkText('Notes/A 2.md', 'Img/x.md', all, { linkFormat: 'relative', useWikilinks: '' }, 'Custom', '#Top'), '[Custom](../Notes/A%202.md#Top)')
  assert.equal(linkText('Notes/A 2.md', 'root.md', all, wiki('shortest'), 'Custom', '#Top'), '[[A 2#Top|Custom]]')
  assert.equal(relativePath('', 'a/b.md'), 'a/b.md')
  assert.equal(relativePath('a/b/c/', 'a/x.md'), '../../x.md')
})

test('locations for new notes and attachments', () => {
  const s = { newNoteLocation: 'root', newNoteFolder: 'Inbox', attachmentLocation: 'folder', attachmentFolder: 'Files/', attachmentSubfolder: 'att' }
  assert.equal(newNoteFolder(s, 'A/b.md'), '')
  assert.equal(newNoteFolder({ ...s, newNoteLocation: 'current' }, 'A/b.md'), 'A/')
  assert.equal(newNoteFolder({ ...s, newNoteLocation: 'folder' }), 'Inbox/')
  assert.equal(attachmentFolderFor(s, 'A/b.md'), 'Files/')
  assert.equal(attachmentFolderFor({ ...s, attachmentFolder: '' }), '')
  assert.equal(attachmentFolderFor({ ...s, attachmentLocation: 'current' }, 'A/b.md'), 'A/')
  assert.equal(attachmentFolderFor({ ...s, attachmentLocation: 'subfolder' }, 'A/b.md'), 'A/att/')
  assert.equal(attachmentFolderFor({ ...s, attachmentLocation: 'subfolder' }), 'att/')
  assert.equal(attachmentFolderFor({ ...s, attachmentLocation: 'root' }, 'A/b.md'), '')
})

test('last edit is rewritten only on a new author or after 10 minutes', () => {
  assert.equal(shouldRecordEdit(undefined, 'ann', 0), true)
  assert.equal(shouldRecordEdit({ by: 'ann', at: 0 }, 'ann', 60_000), false)
  assert.equal(shouldRecordEdit({ by: 'ann', at: 0 }, 'bob', 1), true)
  assert.equal(shouldRecordEdit({ by: 'ann', at: 0 }, 'ann', 11 * 60_000), true)
})

test('bookmarks: old kinds, nested groups, cycles', () => {
  assert.equal(bookmarkKey({ kind: 'note', id: 'x' }), bookmarkKey({ kind: 'file', id: 'x', group: 'g' }))
  const items: Bookmark[] = [
    { kind: 'note', id: 'n1' },
    { kind: 'group', id: 'g1', title: 'Work' },
    { kind: 'search', query: 'tag:#a', group: 'g1' },
    { kind: 'group', id: 'g2', title: 'Sub', group: 'g1' },
    { kind: 'link', url: 'https://x.org', group: 'g2' },
    { kind: 'folder', path: 'A/', group: 'missing' },
  ]
  const tree = bookmarkTree(items)
  assert.deepEqual(tree.map((n) => n.index), [0, 1, 5])
  assert.deepEqual(tree[1].children.map((n) => n.index), [2, 3])
  assert.deepEqual(tree[1].children[1].children.map((n) => n.index), [4])
  assert.equal(isInGroup(items, 'g2', 'g1'), true)
  assert.equal(isInGroup(items, 'g1', 'g2'), false)
  assert.deepEqual(groupMembers(items, 'g1'), [2, 3, 4])
  const cycle: Bookmark[] = [
    { kind: 'group', id: 'a', title: 'A', group: 'b' },
    { kind: 'group', id: 'b', title: 'B', group: 'a' },
  ]
  const ct = bookmarkTree(cycle)
  assert.equal(ct.length, 1)
  assert.equal(ct[0].children.length, 1)
  assert.equal(ct[0].children[0].children.length, 0)
})

test('heading or block under the cursor', () => {
  assert.deepEqual(lineBookmark('n', '## Plan ##'), { kind: 'heading', id: 'n', heading: 'Plan' })
  assert.deepEqual(lineBookmark('n', 'Some text ^abc-1'), { kind: 'block', id: 'n', block: 'abc-1' })
  assert.equal(lineBookmark('n', 'plain'), null)
})
