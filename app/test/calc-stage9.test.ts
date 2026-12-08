import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { calcUseKey, chartSvg, computeCalc, findCalcBlock, patchSliderLine, stepDecimals } from '../../shared/calc.ts'
import { evaluate, type Env } from '../../shared/expr.ts'
import { fieldNames, toCSharpWrapper, toUnityJson, unityClassName } from '../../shared/unityExport.ts'
import { locateBlockEdit } from '../src/renderer/src/bases/blockEdit.ts'
import { unityTarget, writeUnityExport } from '../src/main/unityExport.ts'

const env = { row: { path: '', ctime: 0, mtime: 0, size: 0, tags: [], links: [], embeds: [], props: {} }, formula: () => null, resolve: () => null, backlinks: () => [], file: () => undefined } as Env
const ev = (s: string) => evaluate(s, env)

test('game-design functions: clamp, lerp, smoothstep, norm', () => {
  assert.equal(ev('clamp(15, 0, 10)'), 10)
  assert.equal(ev('clamp(-3, 10, 0)'), 0) // bounds given backwards
  assert.equal(ev('lerp(10, 20, 0.25)'), 12.5)
  assert.equal(ev('lerp(10, 20, 2)'), 20) // t clamped like Mathf.Lerp
  assert.equal(ev('smoothstep(0, 10, 5)'), 0.5)
  assert.equal(ev('smoothstep(3, 3, 2)'), 0)
  assert.equal(ev('smoothstep(3, 3, 3)'), 1)
  assert.equal(ev('norm(25, [25, 75])'), 0.25)
  assert.equal(ev('norm(5, [0, 0])'), 0)
})

test('calc: col.<list>, acc() per call site and per column', () => {
  const r = computeCalc('item: ["a", "b", "c"]\nweight: [1, 3, 4]\npct = norm(weight, col.weight) * 100\ncum = acc(weight)\ntwo = acc(weight) + acc(1)\ncum2 = acc(weight)')
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.rows.map((x) => x[2]), [12.5, 37.5, 50])
  assert.deepEqual(r.rows.map((x) => x[3]), [1, 4, 8])
  assert.deepEqual(r.rows.map((x) => x[4]), [2, 6, 11]) // acc(weight) + acc(1), separate totals
  assert.deepEqual(r.rows.map((x) => x[5]), [1, 4, 8]) // same formula text in another column: its own total
  assert.match(computeCalc('row: 1..2').errors[0], /занято|reserved/)
})

test('calc: line, grouped bar and stacked charts', () => {
  const line = computeCalc('l: 1..3\nx = l\nchart: x')
  assert.equal(line.chartKind, 'line')
  assert.match(chartSvg(line), /<polyline/)
  const one = computeCalc('item: ["Меч"]\ncost: [10]\nchart: bar cost')
  assert.match(chartSvg(one), /<rect [^>]*class="calc-bar calc-bar-0"><title>cost: 10<\/title>/) // a single row draws
  const bar = computeCalc('item: ["a", "b"]\nx: [3, 5]\ny: [2, 1]\nchart: bar x, y')
  assert.equal(chartSvg(bar).match(/<rect /g)!.length, 4)
  const st = computeCalc('m: ["Jan", "Feb"]\nin: [10, 8]\nout: [-4, -12]\nchart: stacked in, out')
  const svg = chartSvg(st)
  assert.equal(st.chartKind, 'stacked')
  assert.match(svg, />-12</) // the axis goes below zero for the negative stack
  const many = computeCalc('l: 1..30\nx = l\nchart: bar x')
  assert.equal((chartSvg(many).match(/text-anchor="middle"/g) ?? []).length, 10) // 30 rows: every 3rd label
})

test('calc: name:/use: imports constants and sums, refuses cycles, depth and missing blocks', () => {
  const notes: Record<string, string> = {
    Economy: '# Eco\n```calc\nname: Prices\nk: 1.5\nlevel: 1..3\ncost = level * 10\n```\n\n```calc\nname: Other\nz: 1\n```',
    A: '```calc\nname: A\nuse: b = [[B#B]]\nx: 1\n```',
    B: '```calc\nname: B\nuse: a = [[A#A]]\ny: 1\n```',
  }
  const resolve = (t: string) => notes[t] ?? null
  assert.equal(findCalcBlock(notes.Economy, 'other')?.trim(), 'name: Other\nz: 1')
  const r = computeCalc('use: eco = [[Economy#Prices]]\nlvl: 1..2\nprice = lvl * eco.k + eco.sum_cost', { resolve })
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.rows.map((x) => x[1]), [61.5, 63])
  assert.deepEqual(r.uses, ['Economy'])
  assert.equal(computeCalc('use: e = [[Economy]]\nv = e.k', { resolve }).rows[0][0], 1.5) // no #Block: the first one
  assert.match(computeCalc('use: a = [[A#A]]', { resolve }).errors[0], /цикл|cycle/)
  assert.match(computeCalc('use: n = [[Nope]]', { resolve }).errors[0], /не найдена|not found/)
  assert.match(computeCalc('use: e = [[Economy#Missing]]', { resolve }).errors[0], /Missing/)
  assert.match(computeCalc('use: e = [[Economy]]').errors[0], /не работают|do not work/) // no resolver
  const chain: Record<string, string> = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`N${i}`, `\`\`\`calc\nuse: p = [[N${i + 1}]]\nv: ${i}\n\`\`\``]))
  assert.match(computeCalc('use: p = [[N1]]', { resolve: (t) => chain[t] ?? '```calc\nv: 0\n```' }).errors[0], /цепочка|chain/)
  // calcUseKey: changes only when an imported note's calc block changes (prose edits and unrelated blocks stay stable)
  const eco1 = '# Eco\nText\n```calc\nk: 1.5\n```'
  const ecoProse = '# Eco\nEdited prose\n```calc\nk: 1.5\n```'
  const ecoCalc = '# Eco\nEdited prose\n```calc\nk: 2.0\n```'
  const useSrc = '```calc\nuse: eco = [[Economy]]\nx = eco.k\n```'
  assert.equal(calcUseKey('```calc\nk: 1\n```', () => eco1), '')
  assert.equal(calcUseKey(useSrc, () => eco1), calcUseKey(useSrc, () => ecoProse))
  assert.notEqual(calcUseKey(useSrc, () => eco1), calcUseKey(useSrc, () => ecoCalc))
  assert.notEqual(calcUseKey(useSrc, () => null), calcUseKey(useSrc, () => eco1))
  // chained use: A -> B -> C and cycle A <-> B
  let cVal = 1
  const deep: Record<string, () => string> = {
    B: () => '```calc\nuse: c = [[C]]\nb = c.v\n```',
    C: () => `\`\`\`calc\nv: ${cVal}\n\`\`\``,
  }
  const k1 = calcUseKey('use: b = [[B]]', (t) => deep[t]?.() ?? null)
  cVal = 2
  const k2 = calcUseKey('use: b = [[B]]', (t) => deep[t]?.() ?? null)
  assert.notEqual(k1, k2)
  assert.ok(calcUseKey('use: a = [[A]]', resolve).length > 0) // cycle terminates
})

test('calc: sliders parse, override while dragging and patch the line once', () => {
  const src = 'k: 1.15 (1..2 step 0.05)\nm: 40 (0..100)\nlevel: 1..2\nc = round(level * k * m)'
  const r = computeCalc(src)
  assert.deepEqual(r.sliders.map((s) => [s.name, s.value, s.min, s.max, s.step]), [['k', 1.15, 1, 2, 0.05], ['m', 40, 0, 100, 1]])
  assert.deepEqual(r.rows.map((x) => x[1]), [46, 92])
  assert.deepEqual(computeCalc(src, { overrides: { k: 2 } }).rows.map((x) => x[1]), [80, 160])
  assert.equal(computeCalc('k: 1.5 (1..2)').sliders[0].step, 0.01)
  assert.equal(stepDecimals(1), 0)
  assert.equal(stepDecimals(0.05), 2)
  assert.equal(stepDecimals(0.25), 2)
  assert.equal(stepDecimals(0.125), 3)
  assert.equal(stepDecimals(1e-5), 5)
  assert.equal(stepDecimals(2.5e-4), 5)
  assert.equal(patchSliderLine('k: 1.15 (1..2 step 0.05)', 1.4), 'k: 1.4 (1..2 step 0.05)')
  assert.equal(computeCalc('l: 1..3').sliders.length, 0) // a range is not a slider
  const note = '# A\n```calc\nk: 1.15 (1..2 step 0.05)\nx = k\n```\n- k: 1.15 (1..2 step 0.05)\n'
  const at = locateBlockEdit(note, { source: 'k: 1.15 (1..2 step 0.05)\nx = k\n', from: 'k: 1.15 (1..2 step 0.05)', to: 'k: 1.4 (1..2 step 0.05)' })!
  assert.equal(note.slice(0, at.from) + at.insert + note.slice(at.to), note.replace('k: 1.15 (1..2 step 0.05)\nx', 'k: 1.4 (1..2 step 0.05)\nx'))
  const twice = '```calc\nk: 1 (0..2)\n```\n```calc\nk: 1 (0..2)\n```'
  assert.equal(locateBlockEdit(twice, { source: 'k: 1 (0..2)\n', from: 'k: 1 (0..2)', to: 'k: 2 (0..2)' }), null) // ambiguous: no write
})

test('Unity export: JsonUtility wrapper, flat array, types, safe field names, C#', () => {
  const r = computeCalc('name: xp curve\nlevel: 1..2\nxp = level * 1.5\nclass: 1\nok = level > 1\n"tag" = 1')
  const t = { ...computeCalc('name: xp curve\nlevel: 1..2\nxp = level * 1.5\nok = level > 1\nlabel = "L" + level'), columns: ['level', 'xp', 'ok', 'label'] }
  assert.ok(r)
  const json = JSON.parse(toUnityJson(t))
  assert.deepEqual(json, { items: [{ level: 1, xp: 1.5, ok: false, label: 'L1' }, { level: 2, xp: 3, ok: true, label: 'L2' }] })
  assert.ok(Array.isArray(JSON.parse(toUnityJson(t, { flat: true }))))
  assert.equal(unityClassName(t), 'XpCurve')
  assert.equal(unityClassName({ columns: [], rows: [], export: 'Assets/Data/drop_table.json' }), 'DropTable')
  assert.deepEqual(fieldNames(['class', '2x', 'a-b', 'a-b', 'уровень']), [
    { json: 'class', cs: '@class' }, { json: '_2x', cs: '_2x' }, { json: 'a_b', cs: 'a_b' }, { json: 'a_b_2', cs: 'a_b_2' }, { json: 'уровень', cs: 'уровень' },
  ])
  const cs = toCSharpWrapper(t)
  assert.match(cs, /public struct XpCurveRow\s*\{\s*public int level;\s*public float xp;\s*public bool ok;\s*public string label;/)
  assert.match(cs, /public class XpCurveData\s*\{\s*public XpCurveRow\[\] items;/)
  assert.match(cs, /\[CreateAssetMenu\(fileName = "XpCurve", menuName = "Bedrock\/XpCurve"\)\]\s*public class XpCurve : ScriptableObject/)
  assert.deepEqual(JSON.parse(toUnityJson({ columns: ['n'], rows: [[null], [2]] })).items, [{ n: 0 }, { n: 2 }]) // null → the type's default
})

test('Unity export path: only data files inside the project folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bd-unity-'))
  const outside = await mkdtemp(join(tmpdir(), 'bd-outside-'))
  try {
    for (const bad of ['../x.json', 'Assets/../../x.json', 'C:/x.json', '/x.json', '\\\\srv\\x.json', 'Assets/x.cs', 'Assets/x.exe', 'a:b.json', 'Assets/./x.json', '', 'x.json.']) {
      assert.ok('error' in unityTarget(root, bad), bad)
    }
    assert.ok('path' in unityTarget(root, 'Assets/Data/xp.json'))
    const written = await writeUnityExport(root, 'Assets/_Project/Data/xp.json', '{"items":[]}')
    assert.match(written, /Assets\/_Project\/Data\/xp\.json$/)
    assert.equal(await readFile(join(root, 'Assets/_Project/Data/xp.json'), 'utf8'), '{"items":[]}')
    await mkdir(join(root, 'Assets'), { recursive: true })
    await symlink(outside, join(root, 'Assets', 'Escape'), 'junction') // a junction needs no admin rights on Windows
    await assert.rejects(writeUnityExport(root, 'Assets/Escape/x.json', '1'), /выходит/)
    await assert.rejects(writeUnityExport(root, 'Assets/Escape/New/x.json', '1'), /выходит/)
    await assert.rejects(writeUnityExport(root, 'x.json', 5), /большой/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})
