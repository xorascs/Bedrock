// Line diff for version history, like GitHub: removed lines (-), added lines (+), a few unchanged lines around them.

export type DiffLine = { kind: ' ' | '-' | '+'; text: string; /** line number before / after */ a?: number; b?: number }

/** Every line of `before` and `after`, marked as kept, removed or added (longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) (endA--, endB--)

  const out: DiffLine[] = a.slice(0, start).map((text, i) => ({ kind: ' ', text, a: i + 1, b: i + 1 }))
  const n = endA - start
  const m = endB - start
  if (n * m > 4_000_000) {
    // shortcut: very large rewrites show as "all removed, all added"; use Myers' algorithm if that matters
    for (let i = start; i < endA; i++) out.push({ kind: '-', text: a[i], a: i + 1 })
    for (let j = start; j < endB; j++) out.push({ kind: '+', text: b[j], b: j + 1 })
  } else {
    // lcs[i][j] = longest common subsequence of a[start+i..endA) and b[start+j..endB)
    const lcs = new Uint32Array((n + 1) * (m + 1))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * (m + 1) + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        out.push({ kind: ' ', text: a[start + i], a: start + i + 1, b: start + j + 1 })
        i++
        j++
      } else if (j < m && (i === n || lcs[i * (m + 1) + j + 1] >= lcs[(i + 1) * (m + 1) + j])) {
        out.push({ kind: '+', text: b[start + j], b: start + j + 1 })
        j++
      } else {
        out.push({ kind: '-', text: a[start + i], a: start + i + 1 })
        i++
      }
    }
  }
  for (let k = 0; k < a.length - endA; k++) out.push({ kind: ' ', text: a[endA + k], a: endA + k + 1, b: endB + k + 1 })
  // removed lines before added ones within each run of changes, as diffs usually read
  for (let k = 0; k < out.length; ) {
    if (out[k].kind === ' ') {
      k++
      continue
    }
    let e = k
    while (e < out.length && out[e].kind !== ' ') e++
    const run = out.slice(k, e)
    out.splice(k, run.length, ...run.filter((l) => l.kind === '-'), ...run.filter((l) => l.kind === '+'))
    k = e
  }
  return out
}

/** Groups of changed lines with `context` unchanged lines around each; far-apart changes are separate groups. */
export function hunks(lines: DiffLine[], context = 3): DiffLine[][] {
  const keep = lines.map(() => false)
  lines.forEach((l, i) => {
    if (l.kind === ' ') return
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true
  })
  const out: DiffLine[][] = []
  let current: DiffLine[] | null = null
  lines.forEach((l, i) => {
    if (!keep[i]) return void (current = null)
    if (!current) out.push((current = []))
    current.push(l)
  })
  return out
}
