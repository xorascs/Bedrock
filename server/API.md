# Bedrock: REST API, MCP, публикация, участники только для чтения

## Токены API

Токен хранится на сервере только как SHA-256 (секрет `TOKEN_<имя>`). Имя токена — автор его правок в истории версий и корзине.

```powershell
npm run token:add -w server -- zapier               # чтение и запись
npm run token:add -w server -- reports --read-only  # только чтение
npm run token:remove -w server -- zapier
npm run token:list -w server
```

Каждый запрос: заголовок `Authorization: Bearer <токен>`. Без токена или с чужим — 401, запись токеном только для чтения — 403.

## REST API: `https://<сервер>/api/<хранилище>/...`

| Запрос | Что делает |
|---|---|
| `GET files[?folder=Папка]` | список: `[{path, kind: note/canvas/base/attachment, size?}]` |
| `GET file?path=Папка/Заметка.md` | текст заметки или базы, JSON холста, байты вложения |
| `PUT file?path=...` (тело — текст) | создать или заменить текст; открытые редакторы получают правку сразу, как от коллеги |
| `POST append?path=...` (тело — текст) | дописать в конец (создаёт заметку, если нет) |
| `DELETE file?path=...` | в общую корзину (восстанавливается в приложении) |
| `GET search?q=слова` | заметки со всеми словами: `[{path, lines}]` |
| `GET backlinks?path=...` | кто ссылается на файл |
| `GET tags` | `{тег: число заметок}` |
| `GET properties?path=...` | свойства (frontmatter) заметки |
| `POST daily/append` (тело — текст) | дописать в сегодняшнюю ежедневную заметку (папка и формат — из «Настроек хранилища»; «сегодня» — по `TIMEZONE` в `wrangler.jsonc`) |

```powershell
curl.exe -H "Authorization: Bearer $env:BEDROCK_TOKEN" -X POST --data-binary "- [ ] позвонить" https://<сервер>/api/main/daily/append
```

## MCP (Claude и другие агенты)

Адрес: `https://<сервер>/mcp/<хранилище>`, транспорт Streamable HTTP, тот же заголовок с токеном. Инструменты: `list_files`, `read_file`, `write_file`, `append_to_file`, `search`, `get_backlinks`, `daily_append`, `delete_file`.

Claude Code:

```powershell
claude mcp add --transport http bedrock https://<сервер>/mcp/main --header "Authorization: Bearer <токен>"
```

Claude Desktop (`claude_desktop_config.json`, через мост `mcp-remote`):

```json
{ "mcpServers": { "bedrock": { "command": "npx", "args": ["mcp-remote", "https://<сервер>/mcp/main", "--header", "Authorization: Bearer <токен>"] } } }
```

Для агента, которому нужно только читать, выдайте токен `--read-only`.

## Публикация: `https://<сервер>/site/<хранилище>/`

Включается в приложении (диалог «Публикация»). Публикуются заметки с `publish: true` и заметки из включённых папок (кроме исключённых и `publish: false`). Ссылки на неопубликованные заметки показываются простым текстом; вложения отдаются только те, что встроены или упомянуты в опубликованных заметках. Свойства: `permalink` (адрес страницы), `description`, `image`/`cover` (превью в соцсетях). Файл `publish.css` в корне хранилища подключается к сайту. Есть `search.json`, `sitemap.xml`, `rss.xml`, `robots.txt`. Пароль сайта хранится как SHA-256; вход ставит cookie на 30 дней, смена пароля выходит у всех.

## Участники только для чтения

```powershell
npm run user:add -w server -- guest --read-only
```

Такой участник получает все заметки и видит коллег, но сервер отбрасывает его правки, загрузку вложений и создание файлов. Локально (`wrangler dev`): `?user=guest&ro=1`.
