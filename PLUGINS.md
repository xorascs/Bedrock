# Плагины Bedrock

Плагин — один файл JavaScript (ES-модуль). Его код хранится в хранилище и виден всем участникам, но запускается только у тех,
кто включил его в «Настройки → Плагины» и подтвердил предупреждение. Если кто-то меняет код плагина, он выключается у всех,
пока каждый не подтвердит новый код.

Установка: «Настройки → Плагины → Установить из файла…». «Удалить для всех» убирает плагин из хранилища.

## Формат

```js
// @name Задачи
// @version 1.0.0
// @author Иван
// @description Счётчик открытых задач
export default (api) => {
  // регистрация…
  return () => {
    /* необязательно: выгрузка (выключение, смена кода, закрытие хранилища) */
  }
}
```

Заголовок `// @…` необязателен: без `@name` приложение спросит название при установке. `@id` задаёт идентификатор (иначе он из названия).
Всё, что плагин зарегистрировал через `api`, приложение убирает само при выгрузке. `import` из npm-пакетов не работает: плагин —
самодостаточный файл; CodeMirror берите из `api.codemirror`.

## API

| Метод | Что делает |
| --- | --- |
| `api.plugin` | `{ id, name, version, author }` |
| `addCommand({ id, name, hotkey?, callback })` | Команда в палитре (Ctrl+P), подпись «Плагин: name»; `hotkey` вида `"Mod+Shift+K"` |
| `addSidePanel({ id, title, icon, side, render })` | Вкладка боковой панели; `icon` — имя иконки Lucide (`"list-checks"`); `render(el)` может вернуть функцию очистки |
| `registerCodeBlock(lang, (el, source) => void)` | Свой блок ` ```lang ` в чтении и Live Preview (языки Bedrock — `mermaid`, `base`, `query` — заняты) |
| `registerEditorExtension(ext)` | Расширение CodeMirror 6 для всех редакторов заметок |
| `addStatusBarItem()` | Возвращает `HTMLElement` в строке состояния |
| `addSettingsTab({ name, render })` | Блок под плагином в «Настройки → Плагины» |
| `on(event, handler)` / `off(event, handler)` | `'create' \| 'modify' \| 'rename' \| 'delete'`, `handler({ id, path, oldPath? })`; правки коллег приходят так же; `modify` — с задержкой 0,5 с |
| `vault.list()` | Заметки: `[{ id, path }]` |
| `vault.read(path)` | Текст заметки или `null` |
| `vault.write(path, text)` | Записать заметку (минимальной правкой, не мешая коллегам); нет такой — создаётся |
| `notice(text)` | Всплывающее сообщение |
| `openFile(path)` | Открыть файл; `false`, если его нет |
| `codemirror` | `{ state, view }` — модули `@codemirror/state` и `@codemirror/view` приложения |

Ошибки плагина показываются в списке плагинов и не роняют приложение.

## Пример

```js
// @name Задачи
// @version 1.0.0
// @author Команда
// @description Счётчик открытых задач, блок ```tasks, панель и подсветка TODO
export default (api) => {
  const open = (text) => (text.match(/^\s*[-*] \[ \]/gm) ?? []).length
  const total = () => api.vault.list().reduce((n, f) => n + open(api.vault.read(f.path) ?? ''), 0)

  // строка состояния, обновляется и от правок коллег
  const status = api.addStatusBarItem()
  const refresh = () => (status.textContent = `Задач: ${total()}`)
  refresh()
  for (const e of ['create', 'modify', 'delete']) api.on(e, refresh)

  api.addCommand({
    id: 'inbox',
    name: 'Добавить задачу во «Входящие»',
    hotkey: 'Mod+Shift+I',
    callback: () => {
      const text = api.vault.read('Входящие.md') ?? '# Входящие\n'
      api.vault.write('Входящие.md', `${text.trimEnd()}\n- [ ] \n`)
      api.openFile('Входящие.md')
    },
  })

  // ```tasks — список заметок с открытыми задачами
  api.registerCodeBlock('tasks', (el) => {
    const list = el.appendChild(document.createElement('ul'))
    for (const f of api.vault.list()) {
      const n = open(api.vault.read(f.path) ?? '')
      if (n) list.appendChild(document.createElement('li')).textContent = `${f.path}: ${n}`
    }
  })

  api.addSidePanel({
    id: 'tasks',
    title: 'Задачи',
    icon: 'list-checks',
    side: 'right',
    render: (el) => {
      const draw = () => {
        el.replaceChildren()
        for (const f of api.vault.list()) {
          if (!open(api.vault.read(f.path) ?? '')) continue
          const a = el.appendChild(document.createElement('a'))
          a.textContent = f.path
          a.style.display = 'block'
          a.onclick = () => api.openFile(f.path)
        }
      }
      draw()
      api.on('modify', draw)
      return () => api.off('modify', draw)
    },
  })

  // подсветка TODO в редакторе
  const { Decoration, MatchDecorator, ViewPlugin } = api.codemirror.view
  const todo = new MatchDecorator({ regexp: /\bTODO\b/g, decoration: Decoration.mark({ attributes: { style: 'background: #fde68a' } }) })
  api.registerEditorExtension(
    ViewPlugin.define((view) => ({
      decorations: todo.createDeco(view),
      update(u) {
        this.decorations = todo.updateDeco(u, this.decorations)
      },
    }), { decorations: (v) => v.decorations }),
  )

  api.addSettingsTab({
    name: 'Задачи',
    render: (el) => {
      el.textContent = `Сейчас открытых задач: ${total()}`
    },
  })

  api.notice('Плагин «Задачи» включён')
  return () => api.notice('Плагин «Задачи» выключен')
}
```
