// Shared bookmarks: a flat list (meta array 'bookmarks'); groups are items too and members name their group's id,
// so every change is one insert or delete in the shared array (concurrent edits merge instead of overwriting).

export type Bookmark = (
  | { kind: 'note' | 'file'; id: string } // 'note' is the old name for a file bookmark
  | { kind: 'folder'; path: string }
  | { kind: 'search'; query: string }
  | { kind: 'heading'; id: string; heading: string }
  | { kind: 'block'; id: string; block: string }
  | { kind: 'graph'; id?: string } // the global graph, or a note's local graph
  | { kind: 'link'; url: string }
  | { kind: 'group'; id: string; title: string }
) & { title?: string; group?: string }

export type BookmarkNode = { b: Bookmark; index: number; children: BookmarkNode[] }

/** What makes two bookmarks the same (group and title don't). */
export function bookmarkKey(b: Bookmark): string {
  switch (b.kind) {
    case 'note':
    case 'file':
      return `file:${b.id}`
    case 'folder':
      return `folder:${b.path}`
    case 'search':
      return `search:${b.query}`
    case 'heading':
      return `heading:${b.id}#${b.heading}`
    case 'block':
      return `block:${b.id}^${b.block}`
    case 'graph':
      return `graph:${b.id ?? ''}`
    case 'link':
      return `link:${b.url}`
    case 'group':
      return `group:${b.id}`
  }
}

/** Nested view of the flat list, in list order; members of a missing group (or of a cycle) show at the top level. */
export function bookmarkTree(items: Bookmark[]): BookmarkNode[] {
  const nodes = items.map((b, index): BookmarkNode => ({ b, index, children: [] }))
  const groups = new Map(nodes.filter((n) => n.b.kind === 'group').map((n) => [(n.b as { id: string }).id, n]))
  const roots: BookmarkNode[] = []
  for (const n of nodes) {
    const parent = n.b.group ? groups.get(n.b.group) : undefined
    if (parent && parent !== n) parent.children.push(n)
    else roots.push(n)
  }
  const seen = new Set<BookmarkNode>()
  const walk = (n: BookmarkNode) => {
    if (seen.has(n)) return
    seen.add(n)
    n.children.forEach(walk)
  }
  roots.forEach(walk)
  for (const n of nodes) if (!seen.has(n)) (walk(n), roots.push(n)) // a cycle: break it at the top
  for (const n of nodes) n.children = n.children.filter((c) => !roots.includes(c))
  return roots
}

/** Whether group `id` is `ancestor` or inside it (a group can't move into itself). */
export function isInGroup(items: Bookmark[], id: string | undefined, ancestor: string): boolean {
  const seen = new Set<string>()
  while (id && !seen.has(id)) {
    if (id === ancestor) return true
    seen.add(id)
    id = items.find((b) => b.kind === 'group' && b.id === id)?.group
  }
  return false
}

/** Indexes of a group's members at any depth (removed along with it). */
export function groupMembers(items: Bookmark[], id: string): number[] {
  return items.flatMap((b, i) => (b.group && isInGroup(items, b.group, id) ? [i] : []))
}

/** Heading or block bookmark for the line under the cursor ("## Plan", "text ^abc"), else null. */
export function lineBookmark(id: string, line: string): Bookmark | null {
  const block = /\s\^([A-Za-z0-9-]+)\s*$/.exec(line)
  if (block) return { kind: 'block', id, block: block[1] }
  const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
  return heading ? { kind: 'heading', id, heading: heading[1] } : null
}
