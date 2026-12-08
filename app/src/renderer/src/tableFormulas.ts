// Formula cells in rendered tables ("=B2 * 1.15"): the evaluation is shared (shared/tableFormulas.ts) with the public site.
import { evalTable } from '../../../../shared/tableFormulas.ts'
import './bases/expr.ts' // the app's language for formula errors

/** Replaces formula cells' text in every rendered table under root (calc blocks have their own). */
export function applyTableFormulas(root: HTMLElement) {
  const tables = root instanceof HTMLTableElement ? [root] : root.querySelectorAll<HTMLTableElement>('table')
  for (const table of tables) {
    if (table.closest('.calc-block')) continue
    const cells = [...table.rows].map((tr) => [...tr.cells])
    const texts = cells.map((r) => r.map((td) => td.textContent ?? ''))
    if (!texts.some((r) => r.some((t) => t.trim().startsWith('=')))) continue
    const shown = evalTable(texts)
    cells.forEach((r, ri) =>
      r.forEach((td, ci) => {
        if (shown[ri][ci] === texts[ri][ci]) return
        td.title = texts[ri][ci].trim()
        td.textContent = shown[ri][ci]
        td.classList.add('cell-formula')
      }),
    )
  }
}
