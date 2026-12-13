# Bedrock MCP (`@bedrock/mcp`)

Полноценный MCP-сервер (Model Context Protocol, JSON-RPC 2.0 по `stdio` и Streamable HTTP) для ИИ-агентов (Antigravity, Claude Code, Claude Desktop, Cursor, Windsurf, VS Code и др.), дающий доступ ко всем возможностям **Bedrock** — локальным и облачным хранилищам, Markdown-заметкам, ссылкам, базам данных `.base`, холстам `.canvas`, расчётным таблицам `calc`, геймдев-инструментам (Unity / GitHub GDD), совместной работе, настройкам `.obsidian` и управлению десктопным приложением через `bedrock://`.

---

## Может ли ИИ получать список файлов и текст из них?

**Да.** Это базовый сценарий работы Bedrock MCP:

1. **Список файлов и папок:**
   - `list_files` — возвращает список файлов хранилища (`path`, `kind`, `id`, `size`, `ctime`, `mtime`, `excluded`, `lastEdit`) с фильтрацией по `folder`, `kind` (`note` | `base` | `canvas` | `attachment` | `other` | `all`), подстроке `pattern` и `limit`.
   - `list_folders` — возвращает все папки в хранилище (включая пустые).
2. **Чтение содержимого и метаданных:**
   - `read_file` — читает полный текст `.md`, `.base`, `.canvas` или `publish.css`, либо:
     - конкретный заголовок/подзаголовок или блок (`section: "#Экономика"`, `"#Система#Уровни"`, `"^block-id"`),
     - нужный диапазон строк (`start_line`, `end_line`, `with_line_numbers: true`),
     - полные метаданные (`include_metadata: true`: YAML-свойства, теги, исходящие ссылки, число слов и символов).
     - `path` понимает как точный путь (`Проекты/GDD.md`), так и короткое имя заметки по правилам Obsidian/Bedrock (`GDD`).
   - `search` — ищет по тексту, `tag:#...`, `path:...`, `file:...`, `line:(...)`, `block:(...)`, `section:(...)` и `[prop:val]`, сразу возвращая совпавшие файлы и сниппеты.
   - `read_canvas` — возвращает разобранный граф узлов и связей `.canvas`.
   - `manage_attachments` (`action: "read_base64"`) — читает бинарные вложения (картинки, PDF, аудио и др.) в `base64` как с локального диска, так и по REST/CRDT (`/v/<vault>/blob/<sha256>`).

Все эти операции работают **в любом подключённом канале**: на локальном диске, через **Google OAuth + WebSocket CRDT** и через серверный **REST API `/api/`**.

---

## Быстрый старт и способы подключения

Требуется **Node.js ≥ 22** (в репозитории проверялось на Node 26; TS-исходники запускаются напрямую через встроенный загрузчик без предварительной сборки).

Зависимости (в корне репозитория `Bedrock`):

```bash
npm install
```

### Способ 1. Вход через Google + выбор хранилища (рекомендуется для облачных и командных vault)

Этот режим работает так же, как вход в приложении Bedrock: браузер открывает Google OAuth (PKCE), после подтверждения MCP-сервер сохраняет refresh-токен в локальной сессии и при выборе хранилища проверяет права на сервере через `GET /v/<vaultId>/whoami`.

#### Вариант А: Настройка один раз через терминал

```bash
npm run mcp -- auth
```

Что произойдёт пошагово:
1. Если в системе ещё нет сохранённого Google-аккаунта (или передан `--force`), откроется браузер со стандартным окном входа Google.
2. После возврата в терминал появится список хранилищ, найденных в десктопном `Bedrock/config.json`, а также вариант `[R]` для подключения любого удалённого хранилища по `serverUrl` + `vaultId`.
3. При наличии серверных данных MCP проверит доступ (`GET /v/<vaultId>/whoami`) с вашим Google ID-токеном и сохранит сессию в файл:
   - Windows: `%APPDATA%\Bedrock-MCP\session.json`
   - macOS: `~/Library/Application Support/Bedrock-MCP/session.json`
   - Linux: `~/.config/Bedrock-MCP/session.json`
   (можно переопределить флагом `--session <путь>` или переменной `BEDROCK_MCP_SESSION`).

Управление сессией из терминала:

```bash
# Проверить текущий аккаунт, активное хранилище и доступные каналы
npm run mcp -- status

# Выйти из Google-аккаунта (удалить refresh token)
npm run mcp -- logout

# Выйти из аккаунта И сбросить сохранённое хранилище
npm run mcp -- logout --clear-vault
```

#### Вариант Б: Вход и выбор хранилища прямо из диалога с ИИ-агентом

Если сервер уже добавлен в MCP-клиент без предварительной авторизации, ИИ-агент может сам провести вас по шагам:

1. `auth_status` — агент увидит `signedIn: false` или список доступных `desktopVaults`.
2. `auth_google_login` — откроет браузер для Google OAuth (`mode: "wait"` дождётся входа; `mode: "start"` вернёт ссылку сразу без ожидания и позволит завершить следующим вызовом `mode: "wait"`).
3. `select_vault` — выберет хранилище по `vault` (из десктопного списка) или по `server_url` + `vault_id` (плюс опциональный `vault_path`, либо `""` для чисто облачного режима без локальной папки) и проверит права на сервере.
4. `auth_logout` — отвязывает аккаунт.

> **Откуда берутся Google OAuth Client ID и URL сервера:**
> По умолчанию они считываются в таком порядке:
> 1. Параметры инструмента / CLI-флаги (`--google-client-id`, `--google-client-secret`, `--server`)
> 2. Переменные окружения (`BEDROCK_GOOGLE_CLIENT_ID`, `BEDROCK_GOOGLE_CLIENT_SECRET`, `BEDROCK_SERVER_URL` или `MAIN_VITE_GOOGLE_CLIENT_ID`, `MAIN_VITE_GOOGLE_CLIENT_SECRET`, `VITE_DEFAULT_SERVER`)
> 3. Автоматический runtime-fallback из `app/.env.local` (если MCP запускается из клона репозитория Bedrock, в котором уже настроен клиент).
> `clientSecret` и `refreshToken` никогда не выводятся в ответы MCP и не попадают в логи.

---

### Способ 2. Автоматическое подключение к десктопному Bedrock (локальная папка + настройки)

Если у вас установлен и хотя бы раз запускался десктопный Bedrock, MCP без дополнительных флагов читает `%APPDATA%\Bedrock\config.json` (или профиль `Bedrock-<profile>` при `--profile` / `BEDROCK_PROFILE`):

```bash
node d:/Bedrock/mcp/src/index.ts
```

или выбор конкретного vault из `config.json`:

```bash
node d:/Bedrock/mcp/src/index.ts --vault "Название хранилища"
```

или напрямую произвольной папки:

```bash
node d:/Bedrock/mcp/src/index.ts --vault-path "D:/Notes/MyVault"
```

> В этом режиме MCP читает и пишет файлы на локальном диске, работает с `.obsidian/*.json`, безопасно в режиме **read-only** читает метаданные и историю `state/*.bin` десктопа (не конфликтуя с запущенным приложением по файловой блокировке LevelDB), а при открытом окне Bedrock изменения мгновенно подхватываются file-watcher’ом и синхронизируются.

---

### Способ 3. Серверные ключи без браузера (`USER_*` или `TOKEN_*`)

Для headless-сред, серверов или автоматизации без интерактивного Google OAuth:

- **Полный live WebSocket CRDT + history + comments + GitHub (`/v/<vault>/...`):**
  ```bash
  node mcp/src/index.ts --server https://sync.example.com --vault-id main --user-key "USER_..." --user "ai-bot"
  ```
- **Серверный REST API (`/api/<vault>/...`):**
  ```bash
  node mcp/src/index.ts --server https://sync.example.com --vault-id main --token "TOKEN_..."
  ```

---

### Способ 4. Локальный dev-сервер (`wrangler dev`)

На `http://127.0.0.1:8787` / `localhost` в dev-режиме сервер принимает запросы с `?user=<name>`, поэтому достаточно:

```bash
node mcp/src/index.ts --server http://127.0.0.1:8787 --vault-id dev-vault --user claude
```

---

## Подключение к популярным ИИ-клиентам

Везде ниже замените `d:/Bedrock` на фактический путь к вашему клону репозитория Bedrock (на Windows в JSON используйте прямые слэши `/` или двойные `\\`).

### Claude Code

Через CLI:

```bash
claude mcp add bedrock -- node d:/Bedrock/mcp/src/index.ts
```

Или добавив `.mcp.json` в корень проекта:

```json
{
  "mcpServers": {
    "bedrock": {
      "command": "node",
      "args": ["d:/Bedrock/mcp/src/index.ts"]
    }
  }
}
```

### Claude Desktop

`%APPDATA%\Claude\claude_desktop_config.json` (Windows) или `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "bedrock": {
      "command": "node",
      "args": ["d:/Bedrock/mcp/src/index.ts"],
      "env": {
        "BEDROCK_GOOGLE_CLIENT_ID": "опционально-если-вне-репозитория",
        "BEDROCK_SERVER_URL": "https://your-sync-server.example"
      }
    }
  }
}
```

Если вы уже выполнили `npm run mcp -- auth`, блок `env` не нужен — достаточно `command` + `args`, MCP автоматически подхватит `session.json` и/или `config.json`.

### Cursor / Windsurf / VS Code / Antigravity

**Cursor** (`.cursor/mcp.json`) или **Antigravity / Windsurf** (`mcp_config.json`):

```json
{
  "mcpServers": {
    "bedrock": {
      "command": "node",
      "args": ["d:/Bedrock/mcp/src/index.ts"]
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "bedrock": {
      "type": "stdio",
      "command": "node",
      "args": ["d:/Bedrock/mcp/src/index.ts"]
    }
  }
}
```

### Режим HTTP (Streamable HTTP, `--http`)

Полезно, если клиент подключается по URL (`http://127.0.0.1:8788/`):

```bash
node mcp/src/index.ts --http --port 8788 --host 127.0.0.1 --http-token "my-secret-token"
```

Запросы отправляются на `POST /` с `Authorization: Bearer my-secret-token` и `Content-Type: application/json` (`GET /health` возвращает статус сервера).

---

## Полный справочник возможностей (54 инструмента, 3 ресурса, 3 промпта)

### 1. Подключение и авторизация (4)

| Инструмент | Что делает |
|---|---|
| `auth_status` | Показывает, подключён ли Google-аккаунт, настройки OAuth, активное хранилище и список локальных vault (`verify: true` проверяет права через `/whoami`). |
| `auth_google_login` | Запускает Google PKCE OAuth в системном браузере (`mode: "wait"` или `"start"`), сохраняет refresh-токен в `session.json`. |
| `select_vault` | Выбирает активный vault (из десктопа или удалённый по `server_url` + `vault_id`), проверяет `/whoami` и сохраняет выбор в сессии. |
| `auth_logout` | Выходит из Google-аккаунта, отзывает refresh-токен и при `clear_vault: true` очищает выбранное хранилище. |

### 2. Хранилище, файлы, папки и управление приложением (14)

| Инструмент | Что делает |
|---|---|
| `vault_status` | Активное хранилище, доступные каналы (`localDisk`, `restApi`, `websocketCrdt`, `obsidianFolder`, `unityExport`), счётчики файлов и настройки. |
| `list_vaults` | Список всех хранилищ из десктопного `config.json` + мгновенное переключение в текущей сессии (`switch_to` / `vault_path`). |
| `app_open_uri` | Управление десктопным приложением через `bedrock://` (`open`, `new`, `daily`, `unique`, `search`, `choose-vault`) и ОС (`reveal_in_os`, `open_external`). |
| `list_files` | Список файлов с фильтрацией по `folder`, `kind`, `pattern`, `include_excluded`, `limit`. |
| `list_folders` | Список всех папок хранилища (включая пустые). |
| `read_file` | Чтение `.md`, `.base`, `.canvas`, `publish.css` целиком, по `#Заголовку`, `^block-id`, диапазону строк, с нумерацией строк и `include_metadata`. |
| `write_file` | Создание или полная перезапись `.md`, `.base`, `.canvas`, `publish.css` (с опциональным шаблоном новой заметки `apply_default_template`). |
| `edit_file` | Точечная замена фрагментов текста (`edits` / `old_text` → `new_text`, `replace_all`, дозапись в конец или вставка в `#Заголовок`). |
| `create_note` | Умное создание заметки в папке по настройкам (`newNoteLocation`), с автоподстановкой шаблона и `{{title}}`/`{{date}}`/`{{time}}` или `open_in_app`. |
| `duplicate_file` | Копирование заметки, базы или холста в новый путь. |
| `rename_file` | Переименование/перемещение файла с **автоматическим обновлением всех `[[wikilinks]]`, markdown-ссылок и `.base`-фильтров** во всём хранилище (`dry_run`). |
| `manage_folder` | Создание, безопасное переименование (с обновлением `[[путей]]` и `file.inFolder(...)`) и удаление/перенос папок в корзину. |
| `manage_trash` | Просмотр корзины (`.trash` и CRDT `trash`), мягкое удаление, восстановление (`restore`) и окончательное удаление. |
| `manage_attachments` | Поиск осиротевших вложений (`find_orphans`), чтение в base64 (`read_base64`), загрузка в `attachmentFolder` (`upload_base64`) — работает и на локальном диске, и через CRDT blob. |

### 3. Поиск, заметки, ссылки, граф, задачи и презентации (14)

| Инструмент | Что делает |
|---|---|
| `search` | Поиск с фильтрами `path:`, `file:`, `tag:`, `line:`, `block:`, `section:`, `[prop:val]`, поддержка RegExp и учёта регистра. |
| `search_and_replace` | Глобальная замена текста или RegExp по выбранным файлам/папкам с обязательным превью через `dry_run`. |
| `daily_note` | Получение или создание ежедневной заметки (`get_or_create`) по `dailyFormat`/`dailyFolder`/`dailyTemplate` и дозапись в конец или под `#Заголовок` (`append`). |
| `unique_note` | Создание timestamp-заметки (`uniqueFormat` / Zettelkasten) с автозащитой от коллизий имён. |
| `manage_templates` | Список шаблонов в `templateFolder` и вставка/применение с подстановкой `{{date}}`, `{{time}}`, `{{title}}`, `{{folder}}`, `{{vault}}`. |
| `note_composer` | Слияние заметки в другую (`merge`, с перенаправлением всех входящих ссылок `update_links`) и вынесение раздела в новую заметку (`extract_heading`). |
| `get_outline` | Оглавление заголовков (`H1..H6`), диапазоны строк и список `^block-id`. |
| `rename_heading` | Переименование заголовка с обновлением всех ссылок `[[Заметка#Старый заголовок]]` по всему хранилищу. |
| `analyze_links` | Входящие (backlinks), исходящие, битые ссылки (`broken`) и неупомянутые упоминания (`unlinked_mentions` с фильтром). |
| `get_graph` | Граф связей (узлы, веса, теги, степень связности) с фильтром по папке, тегу и `include_orphans`. |
| `manage_tasks` | Поиск задач (`list`), фильтрация по статусам `[ ] [/] [x] [-] [?] [!] [>]`, переключение/установка статуса (`toggle`, `set_status`), подсчёт статистики (`stats`). |
| `get_word_count` | Подсчёт слов, символов, строк и времени чтения для заметки или всего хранилища. |
| `parse_slides` | Разбор Markdown-презентации (слайды по `---` и `--`, заметки докладчика `note:`). |
| `export_note_html` | Экспорт заметки в автономный HTML-документ (Markdown, callouts, математика, код, слайды). |

### 4. Свойства, теги, базы `.base` и холсты `.canvas` (7)

| Инструмент | Что делает |
|---|---|
| `manage_properties` | Чтение/установка/удаление YAML-свойств в заметке и глобальный аудит/переименование ключей (`list_all`, `rename_key`, `find_by_property`). |
| `manage_tags` | Дерево тегов (`tree`) с учётом иерархии `#a/b`, поиск заметок по тегу (`find`) и глобальное переименование тега (`rename`, `dry_run`). |
| `bulk_wrangle` | Массовое пакетное обновление frontmatter-свойств и тегов по фильтру (`folder`, `tag`, `has_property`) с поддержкой `dry_run`. |
| `query_base` | Выполнение `.base`-файла или inline YAML/```base блока из заметки: фильтры, вычисляемые формулы (`formula.*`), сортировка, группировка и `summaries`. |
| `manage_base` | Создание и обновление `.base` файлов или представлений (table / cards / list / kanban / calendar / map). |
| `read_canvas` | Чтение и разбор `.canvas` (JSON Canvas 1.0): узлы, группы, цвета, рёбра, текстовый обзор и связанные свойства. |
| `edit_canvas` | Добавление/обновление/удаление узлов (`text`, `file`, `link`, `group`) и связей (`edges`) в `.canvas`. |

### 5. Геймдев, формулы, Unity, GitHub, коллаборация, `.obsidian` и Publish (15)

| Инструмент | Что делает |
|---|---|
| `eval_calc` | Вычисление `calc`-блоков (включая зависимости `use: alias = [[Note#Block]]`), формулы по рядам, суммирование, графики и CSV/JSON-результат. |
| `set_calc_slider` | Изменение значения ползунка/константы в блоке `calc` заметки с мгновенным пересчётом. |
| `eval_markdown_table` | Вычисление и обновление таблиц с формулами ячеек (`<!-- calc: ... -->`, агрегации столбцов). |
| `export_calc_unity` | Превью или экспорт данных `calc` (`export: Assets/...json`) в локальный Unity-проект (`--unity-root`). |
| `game_design_blocks` | Парсинг, валидация конфликтов клавиш (`keymap`) и анализ графа переходов/достижимости (`dialogue`). |
| `unity_github_tools` | Аудит GDD против локальной папки Unity (`audit_gdd_local` / `index_unity_cs`) или GitHub через сервер Bedrock (`audit_gdd_github`, `create_issue`, `create_pr`, `github_status`). |
| `manage_comments` | Чтение, добавление комментариев, ответы в треде и resolve/unresolve на конкретные документы через WebSocket CRDT. |
| `list_mentions` | Поиск `@упоминаний` пользователей и уведомлений по заметкам/комментариям. |
| `list_peers` | Список онлайн-участников (Awareness) в текущем подключённом CRDT-хранилище. |
| `manage_history` | Чтение истории версий/снимков заметки (из `state/snap-*.bin` или сервера `/v/<vault>/history/<id>`) и создание снапшота на сервере. |
| `manage_bookmarks` | Чтение и редактирование закладок (файлы, заголовки, поисковые запросы, группы). |
| `manage_settings` | Чтение и обновление настроек хранилища, ядра и редактора с синхронизацией `.obsidian/*.json` и CRDT. |
| `manage_snippets` | Список, чтение, включение/выключение и сохранение CSS-сниппетов в `.obsidian/snippets/`. |
| `manage_plugins` | Просмотр, включение и выключение community- и team-плагинов Bedrock. |
| `manage_publish` | Проверка публикуемых заметок (`publish: true`), списка сайтов и загрузка/обновление публикации через серверный `/site/` или `publish.css`. |

### Ресурсы MCP (`resources/read`)

- `bedrock://vault/overview` — сводка активного хранилища: папки, счётчики, топ-теги, свойства и 15 последних изменённых файлов.
- `bedrock://vault/settings` — полные настройки Bedrock и состояние `.obsidian`.
- `bedrock://guide/formats` — встроенная памятка по синтаксису Markdown, `calc`, `.base`, `.canvas`, `keymap` и `dialogue` для контекста ИИ.

### Промпты MCP (`prompts/get`)

- `vault_briefing` (`focus_folder?`) — быстрый брифинг по устройству хранилища и открытым задачам.
- `gdd_balance_audit` (`folder?`) — проверка всех блоков `calc`, `keymap`, `dialogue` и дрифта с Unity/GitHub.
- `vault_cleanup` — аудит битых ссылок, осиротевших вложений и изолированных заметок.

---

## Практические сценарии для ИИ

- **«Подключись к моему аккаунту и покажи заметки из папки Проекты»**  
  Агент вызывает `auth_google_login` → открывается браузер → вы выбираете Google-аккаунт → агент вызывает `select_vault` → затем `list_files(folder: "Проекты")` и `read_file(...)`.
- **«Переименуй папку Идеи в Архив/Идеи и обнови все ссылки»**  
  Агент вызывает `manage_folder(action: "rename", folder: "Идеи", new_name: "Архив/Идеи")` — обновятся и папка на диске/в CRDT, и все `[[wikilinks]]`, и `.base`-фильтры.
- **«Проверь баланс экономики в GDD и экспортируй в Unity»**  
  Агент вызывает `search(query: "calc")` → `eval_calc` → при необходимости `set_calc_slider` → `export_calc_unity(dry_run: false)`.
- **«Покажи все открытые задачи по тегу #sprint»**  
  Агент вызывает `manage_tasks(action: "list", status: " ", tag: "sprint")`.

---

## Справочник CLI-флагов и переменных окружения

| Флаг | Переменная окружения | Назначение |
|---|---|---|
| Команда `auth` / `login` | — | Интерактивный вход через Google + выбор хранилища с проверкой `/whoami`. |
| Команда `status` | — | Вывод JSON-состояния авторизации, путей и активного vault. |
| Команда `logout` | — | Удаление сохранённого Google refresh-токена (`--clear-vault` сбрасывает и выбор хранилища). |
| `--vault <name\|id>` | `BEDROCK_VAULT` | Имя (label), `id` или `vaultId` хранилища из `config.json`. |
| `--vault-path <dir>` | `BEDROCK_VAULT_PATH` | Явная локальная папка хранилища. |
| `--profile <name>` | `BEDROCK_PROFILE` | Профиль десктопного Bedrock (`Bedrock-<name>`). |
| `--config <file>` | `BEDROCK_CONFIG` | Явный путь к десктопному `config.json`. |
| `--session <file>` | `BEDROCK_MCP_SESSION` | Явный путь к `session.json` (Google-сессия и выбранный vault). |
| `--server <url>` | `BEDROCK_SERVER_URL` | URL сервера синхронизации Bedrock. |
| `--vault-id <id>` | `BEDROCK_VAULT_ID` | ID хранилища на сервере. |
| `--token <token>` | `BEDROCK_TOKEN` | API-токен `TOKEN_*` для `/api/<vault>/...`. |
| `--user-key <key>` | `BEDROCK_USER_KEY` | Пользовательский ключ `USER_*` вместо Google OAuth. |
| `--user <name>` | `BEDROCK_USER` | Отображаемое имя агента (по умолчанию берётся из Google-профиля). |
| `--unity-root <dir>` | `BEDROCK_UNITY_ROOT` | Путь к локальному проекту Unity (`Assets/...`). |
| `--google-client-id <id>` | `BEDROCK_GOOGLE_CLIENT_ID` | Google OAuth Client ID (fallback: `MAIN_VITE_GOOGLE_CLIENT_ID`, `app/.env.local`). |
| `--google-client-secret <sec>` | `BEDROCK_GOOGLE_CLIENT_SECRET` | Google OAuth Client Secret (fallback: `MAIN_VITE_GOOGLE_CLIENT_SECRET`, `app/.env.local`). |
| `--http` | — | Запуск Streamable HTTP сервера вместо `stdio`. |
| `--port <num>` | `BEDROCK_MCP_PORT` | HTTP-порт (по умолчанию `8788`). |
| `--host <ip>` | `BEDROCK_MCP_HOST` | HTTP-хост (по умолчанию `127.0.0.1`). |
| `--http-token <secret>` | `BEDROCK_MCP_HTTP_TOKEN` | Bearer-токен защиты HTTP-режима. |

## Проверка и тесты

```bash
npm run typecheck -w mcp
npm test -w mcp
```
