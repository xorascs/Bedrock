// Which sidebar tabs sit on which side, in what order (personal, like Obsidian's workspace). Pure, tested in tabs.test.ts.

export type Sides = { left: string[]; right: string[] }

/** The saved layout, with panels that no longer exist dropped and new ones added to their default side. */
export function normalizeSides(saved: unknown, panels: { id: string; defaultSide: 'left' | 'right' }[]): Sides {
  const s = saved as Partial<Sides> | null
  const known = new Set(panels.map((p) => p.id))
  const seen = new Set<string>()
  const keep = (ids: unknown) =>
    (Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === 'string' && known.has(id) && !seen.has(id) && !!seen.add(id))
  const out = { left: keep(s?.left), right: keep(s?.right) }
  for (const p of panels) if (!seen.has(p.id)) out[p.defaultSide].push(p.id)
  return out
}

/** Moves panel `id` to `side`, before `before` (at the end when omitted or not on that side). */
export function movePanel(sides: Sides, id: string, side: 'left' | 'right', before?: string): Sides {
  const out = { left: sides.left.filter((x) => x !== id), right: sides.right.filter((x) => x !== id) }
  const at = before ? out[side].indexOf(before) : -1
  out[side].splice(at < 0 ? out[side].length : at, 0, id)
  return out
}
