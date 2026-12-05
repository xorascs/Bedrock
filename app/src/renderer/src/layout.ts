// The window's split layout: a tree of rows / columns whose leaves are panes (each with its own tabs).

export type Layout = { pane: string } | { dir: 'row' | 'column'; children: Layout[]; sizes: number[] }

export const leaves = (node: Layout): string[] => ('pane' in node ? [node.pane] : node.children.flatMap(leaves))

/** Adds pane `id` next to `target`: to the right ('row') or below ('column'). */
export function insertSplit(node: Layout, target: string, id: string, dir: 'row' | 'column'): Layout {
  if ('pane' in node) return node.pane === target ? { dir, children: [node, { pane: id }], sizes: [1, 1] } : node
  const i = node.children.findIndex((c) => 'pane' in c && c.pane === target)
  if (i >= 0 && node.dir === dir) {
    const half = node.sizes[i] / 2
    return {
      ...node,
      children: [...node.children.slice(0, i + 1), { pane: id }, ...node.children.slice(i + 1)],
      sizes: [...node.sizes.slice(0, i), half, half, ...node.sizes.slice(i + 1)],
    }
  }
  return { ...node, children: node.children.map((c) => insertSplit(c, target, id, dir)) }
}

/** The layout without `target`; a split left with one child becomes that child. Null when nothing is left. */
export function removePane(node: Layout, target: string): Layout | null {
  if ('pane' in node) return node.pane === target ? null : node
  const kept: [Layout, number][] = []
  node.children.forEach((c, i) => {
    const next = removePane(c, target)
    if (next) kept.push([next, node.sizes[i]])
  })
  if (!kept.length) return null
  if (kept.length === 1) return kept[0][0]
  return { ...node, children: kept.map((k) => k[0]), sizes: kept.map((k) => k[1]) }
}

/** Sets the sizes of the split at `path` (child indexes from the root). */
export function setSizes(node: Layout, path: number[], sizes: number[]): Layout {
  if ('pane' in node) return node
  if (!path.length) return { ...node, sizes }
  const [i, ...rest] = path
  return { ...node, children: node.children.map((c, j) => (j === i ? setSizes(c, rest, sizes) : c)) }
}

/** A saved layout is used only if it is well-formed. */
export function isLayout(v: unknown): v is Layout {
  if (!v || typeof v !== 'object') return false
  const n = v as Record<string, unknown>
  if (typeof n.pane === 'string') return true
  return (n.dir === 'row' || n.dir === 'column') && Array.isArray(n.children) && n.children.length >= 2 && n.children.every(isLayout) &&
    Array.isArray(n.sizes) && n.sizes.length === n.children.length && n.sizes.every((s) => typeof s === 'number' && s > 0)
}
