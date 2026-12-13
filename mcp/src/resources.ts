// Assembles the full Bedrock MCP server registry: all tools, AI-oriented resources, and workflow prompts.
import { sortTagTree, tagTree, vaultProperties } from '../../app/src/renderer/src/vaultRefactor.ts'
import { McpServer, type PromptDefinition, type ResourceDefinition } from './protocol.ts'
import { authTools } from './tools/auth.ts'
import { dataViewTools } from './tools/data-views.ts'
import { gamedevCollabTools } from './tools/gamedev-collab.ts'
import { jsonOut } from './tools/helpers.ts'
import { notesSearchTools } from './tools/notes-search.ts'
import { vaultFileTools } from './tools/vault-files.ts'
import { BedrockStore, type BedrockMcpOptions } from './vault-store.ts'

const AGENT_INSTRUCTIONS = `Bedrock MCP — сервер для ИИ-агентов по работе с командным хранилищем Bedrock (Obsidian-совместимый формат + CRDT).

Основные правила работы:
1. В начале работы вызови \`vault_status\` или \`auth_status\` (либо прочти ресурс \`bedrock://vault/overview\`). Если хранилище ещё не подключено или нужен вход через Google — вызови \`auth_google_login\`, а затем \`select_vault\` для выбора хранилища.
2. Форматы файлов: \`.md\` (заметки с YAML frontmatter, callout \`> [!note]\`, \`[[wikilinks]]\`, задачами \`[ ] [/] [x] [-] [?] [!] [>]\`, \`\`\`calc, \`\`\`keymap, \`\`\`dialogue, \`\`\`base, \`\`\`query, \`\`\`mermaid, KaTeX \`$$...$$\`), \`.base\` (YAML баз данных), \`.canvas\` (JSON Canvas 1.0).
3. Для безопасного редактирования предпочитай \`edit_file\`, для массовых правок используй \`dry_run: true\` в \`search_and_replace\`, \`bulk_wrangle\`, \`manage_tags\`, \`manage_properties\`.
4. При переименовании файлов, папок и заголовков используй \`rename_file\`, \`manage_folder\` и \`rename_heading\` — они автоматически обновят все ссылки и \`file.inFolder(...)\` по всему хранилищу.
5. Для расчётов и проверки геймдизайн-спецификаций вызывай \`eval_calc\`, \`query_base\`, \`eval_markdown_table\` и \`game_design_blocks\` вместо ручных вычислений.`

const FORMAT_GUIDE = `# Справочник форматов Bedrock для ИИ-агентов

## 1. Заметки (.md)
- YAML Frontmatter: \`---\` в начале файла (\`tags\`, \`aliases\`, \`status\`, \`cssclasses\`, \`publish\`, \`permalink\`, \`verified_at\`, даты \`YYYY-MM-DD\`).
- Ссылки: \`[[Заметка]]\`, \`[[Папка/Заметка|Алиас]]\`, \`[[Заметка#Заголовок]]\`, \`[[Заметка#^block-id]]\`, встраивание \`![[...]]\`.
- Статусы задач: \`[ ]\` открыта, \`[/]\` в работе, \`[x]\` выполнена, \`[-]\` отменена, \`[?]\` вопрос, \`[!]\` важно, \`[>]\` перенесена.
- Слайды: горизонтальный разделитель \`---\`, вертикальный \`--\`, заметки докладчика после \`note:\`.

## 2. Таблицы баланса (\`\`\`calc)
\`\`\`calc
name: Economy
level: 1..10
k: 1.15 (1..2 step 0.05)
xp = round(level ^ 2 * 100 * k)
total = (prev.total || 0) + xp
sum: xp
chart: line xp, total
export: Assets/Data/xp.json
\`\`\`
Поддерживает \`use: econ = [[Заметка#Блок]]\` (доступ к \`econ.<const>\` и \`econ.sum_<col>\`), \`acc(x)\`, \`col.<list>\`, \`prev.<col>\`, \`row\`.

## 3. Базы (.base и \`\`\`base)
YAML с \`filters\`, \`formulas\`, \`properties\` (\`displayName\`, \`options\`), \`summaries\`, \`views\` (\`type: table | cards | list | kanban | calendar | map\`).
Язык формул: \`file.*\`, \`note.*\`, \`formula.*\`, \`this\`, \`if()\`, \`now()\`, \`today()\`, \`date()\`, \`file.hasTag()\`, \`file.inFolder()\`, \`file.hasLink()\`.

## 4. Холсты (.canvas, JSON Canvas 1.0)
Используй \`read_canvas\` и \`edit_canvas\` — узлы \`text | file | link | group\`, связи \`edges\`, цвета \`"1"\`–\`"6"\`, отступы табом (\`\\t\`).

## 5. Игровые блоки (\`\`\`keymap и \`\`\`dialogue)
- \`keymap\`: секции \`[Контекст]\`, строки \`Клавиша | Действие | Примечание\`, модификатор \`Hold\`.
- \`dialogue\`: узлы \`# id\`, реплики \`Спикер: Текст\`, условия \`? flag\` / \`? !flag\`, выборы \`> Текст [set: flag] -> target\`, конец \`-> END\`.`

function createResources(store: BedrockStore): ResourceDefinition[] {
  return [
    {
      uri: 'bedrock://vault/overview',
      name: 'Обзор хранилища Bedrock',
      description: 'Живая сводка активного хранилища: пути, каналы доступа, папки, теги, свойства и недавние файлы.',
      mimeType: 'application/json',
      read: async () => {
        const files = await store.listFiles({ includeExcluded: true })
        const folders = await store.listFolders()
        const notes = await store.allNotesWithText()
        const types = await store.getPropertyTypes()
        const tags = sortTagTree(
          tagTree(notes.map((n) => n.tags)),
          'count',
        )
        const props = vaultProperties(
          notes.map((n) => n.props),
          types,
        ).sort((a, b) => b.count - a.count)
        const recent = [...files]
          .filter((f) => f.mtime)
          .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
          .slice(0, 15)
          .map((f) => ({ path: f.path, kind: f.kind, mtime: f.mtime }))
        return jsonOut({
          vaultId: store.vaultId,
          vaultPath: store.vaultPath,
          serverUrl: store.serverUrl,
          unityRoot: store.unityRoot,
          capabilities: {
            localDisk: store.hasLocal,
            restApi: store.hasRest,
            websocketCrdt: store.hasSync,
            obsidianFolder: await store.hasObsidianFolder(),
          },
          counts: {
            totalFiles: files.length,
            notes: files.filter((f) => f.kind === 'note').length,
            bases: files.filter((f) => f.kind === 'base').length,
            canvases: files.filter((f) => f.kind === 'canvas').length,
            attachments: files.filter((f) => f.kind === 'attachment').length,
            folders: folders.length,
          },
          folders,
          topTags: tags.slice(0, 30),
          properties: props.slice(0, 30),
          recentFiles: recent,
        })
      },
    },
    {
      uri: 'bedrock://vault/settings',
      name: 'Настройки хранилища и .obsidian',
      description: 'Эффективные настройки хранилища Bedrock, активные модули ядра и настройки редактора/темы.',
      mimeType: 'application/json',
      read: async () => jsonOut(await store.buildBridgeState()),
    },
    {
      uri: 'bedrock://guide/formats',
      name: 'Справочник форматов Bedrock',
      description: 'Краткий справочник синтаксиса Bedrock для заметок, calc, .base, .canvas, keymap и dialogue.',
      mimeType: 'text/markdown',
      read: () => FORMAT_GUIDE,
    },
  ]
}

function createPrompts(): PromptDefinition[] {
  return [
    {
      name: 'vault_briefing',
      description: 'Быстрый обзор хранилища Bedrock: структура, теги, недавние заметки и открытые задачи.',
      arguments: [{ name: 'focus_folder', description: 'Необязательная папка для фокусного обзора' }],
      get: (args) => ({
        description: 'Сформировать краткий и полезный брифинг по хранилищу Bedrock',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Изучи хранилище Bedrock${args.focus_folder ? ` (фокус на папке "${args.focus_folder}")` : ''}:
1. Вызови \`vault_status\`, \`list_folders\` и \`manage_tags\` (action="tree").
2. Вызови \`manage_tasks\` (action="list", status=" ") для открытых задач.
3. Выведи структурированное резюме: устройство хранилища, ключевые разделы, недавние изменения и приоритетные открытые задачи.`,
            },
          },
        ],
      }),
    },
    {
      name: 'gdd_balance_audit',
      description: 'Полный аудит GDD в Bedrock: расчёты ```calc, блоки ```keymap и ```dialogue, ссылки на Unity/GitHub и GDD Drift.',
      arguments: [{ name: 'folder', description: 'Папка GDD (необязательно)' }],
      get: (args) => ({
        description: 'Проверить консистентность GDD, баланса и связей с Unity/GitHub',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Проведи комплексный аудит GDD${args.folder ? ` в папке "${args.folder}"` : ''}:
1. Найди заметки с блоками \`calc\`, \`keymap\`, \`dialogue\` через \`search\` (\`content:calc\` / \`list_files\`).
2. Проверь расчёты через \`eval_calc\`, конфликты клавиш и графы диалогов через \`game_design_blocks\`.
3. Если настроены Unity или GitHub — выполни \`unity_github_tools\` (audit_gdd_local / audit_gdd_github).
4. Отчитайся о найденных ошибках, конфликтах и расхождениях.`,
            },
          },
        ],
      }),
    },
    {
      name: 'vault_cleanup',
      description: 'Аудит чистоты хранилища: битые ссылки, неиспользуемые вложения, неупомянутые связи и изолированные заметки.',
      get: () => ({
        description: 'Найти проблемы структуры и гигиены хранилища без внесения изменений до подтверждения',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Проверь состояние хранилища Bedrock (ничего не удаляя без моего подтверждения):
1. Вызови \`analyze_links\` (action="broken").
2. Вызови \`manage_attachments\` (action="find_orphans").
3. Вызови \`get_graph\` (include_orphans=true) и выдели заметки со степенью 0 (сироты).
4. Предложи план исправления и покажи конкретные списки.`,
            },
          },
        ],
      }),
    },
  ]
}

export function createBedrockMcp(opts: BedrockMcpOptions = {}): { mcp: McpServer; store: BedrockStore } {
  const store = new BedrockStore(opts)
  const tools = [
    ...authTools(store),
    ...vaultFileTools(store),
    ...notesSearchTools(store),
    ...dataViewTools(store),
    ...gamedevCollabTools(store),
  ]
  const mcp = new McpServer({
    name: 'bedrock-mcp',
    version: '1.0.0',
    instructions: AGENT_INSTRUCTIONS,
    tools,
    resources: createResources(store),
    prompts: createPrompts(),
  })
  return { mcp, store }
}
