// ```calc in the app: the shared table/chart (shared/calc.ts) plus what-if sliders and an export menu (CSV, Unity JSON / C#).
import { calcHtml, type CalcResult, calcUseKey, computeCalc, patchSliderLine, type Slider, stepDecimals, toCsv } from '../../../../../shared/calc.ts'
import { toCSharpWrapper, toUnityJson, unityClassName } from '../../../../../shared/unityExport.ts'
import { showContextMenu, type MenuItem } from '../ContextMenu'
import { downloadBlob } from '../download.ts'
import { tx } from '../i18n.ts'
import { isNonDesktop } from '../mobile.ts'
import { notify } from '../notice.ts'
import { githubConfig, isGithubReadOnly, openBalancePrDialog } from '../githubClient'
import { BLOCK_EDIT, type BlockEdit } from './blockEdit.ts'
import './expr.ts' // the app's language for formula errors

export { computeCalc, toCsv }

/** [[target]] → note text, for use: (App sets it from the vault). */
let resolveNote: ((target: string) => string | null) | undefined
export function setCalcResolver(fn: (target: string) => string | null) {
  resolveNote = fn
}

/** Fingerprint of notes referenced via use:, used by Live Preview to redraw when imported calc blocks change. */
export const calcDepsKey = (source: string) => calcUseKey(source, resolveNote)

export function renderCalc(el: HTMLElement, source: string) {
  const compute = (overrides?: Record<string, number>) => computeCalc(source, { resolve: resolveNote, overrides })
  let result = compute()
  el.classList.add('calc-block')
  if (result.uses.length) el.dataset.uses = result.uses.join('|') // Reading re-renders when other notes change
  el.innerHTML = calcHtml(result) // built from escaped values only
  if (result.sliders.length) el.prepend(sliders(el, source, result.sliders, (r) => (result = r), compute))
  if (!result.columns.length) return
  const bar = document.createElement('div')
  bar.className = 'calc-actions'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'calc-export'
  button.textContent = tx('Экспорт')
  button.title = tx('CSV, JSON и C# для Unity')
  button.onclick = (e) => {
    e.stopPropagation()
    const r = button.getBoundingClientRect()
    void exportMenu(result).then((items) => showContextMenu({ clientX: r.left, clientY: r.bottom + 4 }, items))
  }
  bar.append(button)
  el.append(bar)
}

/**
 * What-if controls for "k: 1.15 (1..2 step 0.05)": a filled track, the value as a field you can also type into, the
 * range under the track. Dragging (or typing) recomputes only .calc-output; releasing (or Enter / leaving the field)
 * writes the value into the note once.
 */
function sliders(el: HTMLElement, source: string, list: Slider[], set: (r: CalcResult) => void, compute: (o: Record<string, number>) => CalcResult): HTMLElement {
  const box = document.createElement('div')
  box.className = 'calc-sliders'
  const values: Record<string, number> = Object.fromEntries(list.map((s) => [s.name, s.value]))
  // one value column for the whole panel, so every track is the same length
  box.style.setProperty('--calc-value-w', `${Math.max(...list.flatMap((s) => [s.min, s.max, s.value].map((v) => v.toFixed(stepDecimals(s.step)).length))) + 2}ch`)
  const redraw = () => {
    const r = compute(values)
    set(r)
    const fresh = document.createElement('div')
    fresh.innerHTML = calcHtml(r)
    el.querySelector('.calc-output')?.replaceWith(fresh.firstElementChild!)
  }
  for (const s of list) {
    const digits = stepDecimals(s.step)
    const fmt = (v: number) => v.toFixed(digits)
    const row = document.createElement('div')
    row.className = 'calc-slider'
    const id = `calc-${Math.random().toString(36).slice(2, 9)}`
    const name = document.createElement('label')
    name.className = 'calc-slider-name'
    name.htmlFor = id
    name.textContent = s.name
    const range = document.createElement('input')
    range.type = 'range'
    range.id = id
    range.min = String(s.min)
    range.max = String(s.max)
    range.step = String(s.step)
    range.value = String(s.value)
    const field = document.createElement('input')
    // text, not number: a number field shows "1,50" in a Russian locale while the note says 1.5
    field.type = 'text'
    field.inputMode = 'decimal'
    field.className = 'calc-slider-value'
    field.value = fmt(s.value)
    field.setAttribute('aria-label', s.name)
    field.spellcheck = false
    const typed = () => Number(field.value.trim().replace(',', '.'))
    const track = document.createElement('div')
    track.className = 'calc-slider-track'
    const scale = document.createElement('div')
    scale.className = 'calc-slider-scale'
    scale.setAttribute('aria-hidden', 'true')
    for (const v of [s.min, s.max]) scale.append(Object.assign(document.createElement('span'), { textContent: fmt(v) }))
    track.append(range, scale)
    const fill = () => row.style.setProperty('--p', `${s.max > s.min ? Math.min(100, Math.max(0, ((values[s.name] - s.min) / (s.max - s.min)) * 100)) : 0}%`)
    const take = (raw: number) => {
      values[s.name] = Number(Math.min(s.max, Math.max(s.min, raw)).toFixed(digits))
      range.value = String(values[s.name])
      row.classList.toggle('is-changed', values[s.name] !== s.value)
      fill()
      redraw()
    }
    const commit = () => {
      if (values[s.name] === s.value) return
      const to = patchSliderLine(s.line, values[s.name])
      if (to !== s.line) el.dispatchEvent(new CustomEvent<BlockEdit>(BLOCK_EDIT, { bubbles: true, detail: { source, from: s.line, to } }))
    }
    range.oninput = () => {
      take(Number(range.value))
      field.value = fmt(values[s.name])
    }
    range.onchange = commit
    field.oninput = () => {
      if (field.value.trim() !== '' && Number.isFinite(typed())) take(typed())
    }
    field.onblur = () => {
      if (field.value.trim() === '' || !Number.isFinite(typed())) take(s.value) // emptied or not a number: back to the written value
      field.value = fmt(values[s.name])
      commit()
    }
    field.onkeydown = (e) => {
      e.stopPropagation() // Live Preview: typed keys stay in the field
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        take(values[s.name] + (e.key === 'ArrowUp' ? 1 : -1) * s.step * (e.shiftKey ? 10 : 1))
        field.value = fmt(values[s.name])
      }
      if (e.key === 'Enter') field.blur()
      if (e.key === 'Escape') {
        take(s.value)
        field.value = fmt(s.value)
        field.blur()
      }
    }
    fill()
    row.append(name, track, field)
    box.append(row)
  }
  return box
}

async function exportMenu(r: CalcResult): Promise<MenuItem[]> {
  const base = unityClassName(r)
  const copy = (text: string, what: string) => () => void navigator.clipboard.writeText(text).then(() => notify(tx('{0} скопирован', what), 'info'))
  const save = (text: string, name: string, type: string) => () => downloadBlob(new Blob([text], { type }), name)
  const items: MenuItem[] = [
    { label: tx('Скачать CSV'), run: save(toCsv(r), `${base}.csv`, 'text/csv') },
    { label: tx('Скачать JSON (Unity)'), run: save(toUnityJson(r), `${base}.json`, 'application/json') },
    { label: tx('Копировать JSON (Unity)'), run: copy(toUnityJson(r), 'JSON') },
    { label: tx('Копировать JSON-массив (Newtonsoft)'), run: copy(toUnityJson(r, { flat: true }), 'JSON') },
    { separator: true },
    { label: tx('Копировать C# (struct + ScriptableObject)'), run: copy(toCSharpWrapper(r), 'C#') },
    { label: tx('Скачать C#'), run: save(toCSharpWrapper(r), `${base}.cs`, 'text/plain') },
  ]
  const ghCfg = githubConfig()
  if (ghCfg && !isGithubReadOnly()) {
    const suggestedPath = r.export || `${ghCfg.assetsRoot || 'Assets/_Project'}/Data/${base}.json`
    const prContent = /\.json$/i.test(suggestedPath) ? toUnityJson(r) : toCsv(r)
    items.push(
      { separator: true },
      {
        label: tx('Отправить PR в GitHub…'),
        run: () => openBalancePrDialog({ suggestedPath, content: prContent, defaultTitle: tx('Обновить баланс: {0}', base) }),
      },
    )
  }
  if (isNonDesktop()) return items
  const root = await window.bedrock.unityRoot()
  items.push({ separator: true })
  if (r.export) {
    items.push({
      label: root ? tx('Записать в Unity: {0}', r.export) : tx('Записать в Unity (сначала выберите папку проекта)'),
      disabled: !root,
      run: () => void writeExport(r),
    })
  } else items.push({ label: tx('Записать в Unity: добавьте строку «export: Assets/…/файл.json»'), disabled: true, run: () => {} })
  items.push({ label: root ? tx('Папка проекта Unity: {0}', root) : tx('Выбрать папку проекта Unity…'), run: () => void window.bedrock.pickUnityRoot() })
  return items
}

async function writeExport(r: CalcResult) {
  const path = r.export!
  const content = /\.json$/i.test(path) ? toUnityJson(r) : toCsv(r) // .csv / .txt (TextAsset)
  try {
    const written = await window.bedrock.writeUnityExport(path, content)
    notify(tx('Записано: {0}', written), 'info')
  } catch (e) {
    notify(tx('Не удалось записать в Unity: {0}', (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
  }
}
