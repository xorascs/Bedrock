import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dialogueStaticHtml, parseDialogue, passes, toDialogueJson } from '../dialogue.ts'
import { keymapHtml, normalizeKey, parseKeymap, toKeymapJson } from '../keymap.ts'

test('keys normalize: modifier order, case, spaces, synonyms, hold', () => {
  assert.equal(normalizeKey('shift + ctrl+ a'), 'Ctrl+Shift+A')
  assert.equal(normalizeKey('Ctrl+Shift+A'), 'Ctrl+Shift+A')
  assert.equal(normalizeKey('ЛКМ'), 'LMB')
  assert.equal(normalizeKey('Mouse0'), 'LMB')
  assert.equal(normalizeKey('Пробел'), 'Space')
  assert.equal(normalizeKey('esc'), 'Esc')
  assert.equal(normalizeKey('Hold E'), 'E:hold')
  assert.equal(normalizeKey('E (Hold)'), 'E:hold')
  assert.equal(normalizeKey('Press E'), 'E')
  assert.equal(normalizeKey('f5'), 'F5')
  assert.equal(normalizeKey('Cmd+Z'), 'Meta+Z')
})

test('keymap: duplicates in a context and against [Общее] are conflicts; V vs Ctrl+V and hold vs press overlap', () => {
  const k = parseKeymap(`[Пешком]
W / Up | Вперёд
Space | Прыжок
пробел | Присесть
V | Голос
E | Взять
Hold E | Подобрать всё
[В фургоне]
Ctrl+V | Вставить груз
Esc | Выйти из фургона
[Общее]
esc | Пауза
плохая строка`)
  assert.deepEqual(k.contexts.map((c) => [c.name, c.general, c.rows.length]), [['Пешком', false, 7], ['В фургоне', false, 2], ['Общее', true, 1]])
  const levels = k.issues.map((i) => [i.line, i.level])
  assert.deepEqual(levels, [[4, 'conflict'], [7, 'overlap'], [10, 'conflict'], [13, 'conflict']])
  assert.match(k.issues[0].message, /Space|пробел/)
  assert.match(k.issues[2].message, /Пауза/) // Esc in a context against Esc in [Общее]
  assert.equal(parseKeymap('[A]\nV | x\n[B]\nCtrl+V | y').issues.length, 0) // different contexts, neither general: fine
  assert.equal(parseKeymap('[A]\nV | x\nCtrl+V | y').issues[0].level, 'overlap')
  const json = JSON.parse(toKeymapJson(k))
  assert.deepEqual(json.contexts[0].bindings[0], { key: 'W', action: 'Вперёд', note: '' })
  assert.equal(json.contexts[0].bindings[6].key, 'E:hold')
  const html = keymapHtml(parseKeymap('[<img src=x onerror=alert(1)>]\n<b>Q</b> | <script>x</script>'))
  assert.doesNotMatch(html, /<img|<script|<b>/)
  assert.match(html, /<kbd>&lt;b&gt;Q&lt;<\/kbd>/) // (the / splits it into two keys, as "W / Up" does)
  assert.match(keymapHtml(k), /<tr class="km-conflict"><td class="km-keys"><kbd>пробел<\/kbd>/)
})

const SRC = `# start
Торговец: Чего тебе?
? !has_key Торговец: Без ключа не пущу.
> Купить ключ [set: has_key, paid] -> shop
? has_key
> Пройти -> gate
> Уйти -> END
# shop
Торговец: Держи.
-> start
# gate
Стража: Проходи. [unset: x]
> Назад [unset: has_key] -> start
# lost
Никто сюда не попадёт.
# shop
> Битый -> nowhere
> без перехода`

test('dialogue: nodes, guards, choices with flags, goto, and every check', () => {
  const d = parseDialogue(SRC)
  assert.equal(d.start, 'start')
  const start = d.nodes[0]
  assert.deepEqual(start.lines.map((l) => [l.speaker, l.text, l.cond]), [['Торговец', 'Чего тебе?', null], ['Торговец', 'Без ключа не пущу.', { flag: 'has_key', not: true }]])
  assert.deepEqual(start.choices.map((c) => [c.text, c.target, c.cond, c.set]), [
    ['Купить ключ', 'shop', null, ['has_key', 'paid']],
    ['Пройти', 'gate', { flag: 'has_key', not: false }, []], // a guard alone on its line guards the next one
    ['Уйти', 'END', null, []],
  ])
  assert.equal(d.nodes[1].next, 'start')
  assert.deepEqual(d.nodes[2].choices[0].unset, ['has_key'])
  const msgs = d.issues.map((i) => i.message).join('\n')
  assert.match(msgs, /«shop» уже есть|“shop” already/)
  assert.match(msgs, /нет узла «nowhere»|no node “nowhere”/)
  assert.match(msgs, /нет перехода|no “-> node”/)
  assert.match(msgs, /«lost» недостижим|“lost” cannot be reached/)
  assert.doesNotMatch(msgs, /«gate» недостижим|«shop» недостижим/) // the start ↔ shop cycle is fine
  assert.ok(passes({ flag: 'a', not: true }, new Set()))
  assert.ok(!passes({ flag: 'a', not: false }, new Set()))
  assert.match(parseDialogue('').issues[0].message, /start/)
  assert.equal(parseDialogue('Привет\n> Пока -> END').nodes[0].id, 'start') // lines before any # form "start"
})

test('dialogue: static HTML links choices to nodes and escapes everything; JSON for JsonUtility', () => {
  const d = parseDialogue('# start\n<b>NPC</b>: <script>alert(1)</script>\n> "go" -> next\n# next\n> end -> END')
  const html = dialogueStaticHtml(d, 'p')
  assert.doesNotMatch(html, /<script|<b>NPC/)
  assert.match(html, /<section class="dlg-node" id="p-next">/)
  assert.match(html, /&quot;go&quot;  → <a href="#p-next">next<\/a>/)
  const json = JSON.parse(toDialogueJson(parseDialogue(SRC)))
  assert.equal(json.start, 'start')
  assert.deepEqual(json.nodes[0].choices[1], { text: 'Пройти', target: 'gate', flag: 'has_key', not: false, set: [], unset: [] })
  assert.deepEqual(json.nodes[0].lines[0], { speaker: 'Торговец', text: 'Чего тебе?', flag: '', not: false })
})
