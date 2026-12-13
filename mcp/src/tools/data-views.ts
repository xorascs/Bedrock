// Tools for YAML frontmatter properties, tags, bulk Wrangler, Bases (.base & ```base), and JSON Canvases (.canvas).
import * as Y from 'yjs'
import { stringify as stringifyYaml } from 'yaml'
import { parseBase, runView, safeNoteName, type BaseConfig, type BaseView, type Filter, type ViewType } from '../../../app/src/renderer/src/bases/base.ts'
import { align, arrange, distribute, type Align, type Box } from '../../../app/src/renderer/src/canvasLayout.ts'
import { folderPrefix } from '../../../app/src/renderer/src/fileOps.ts'
import { displayName, inlineTags, linkResolver } from '../../../app/src/renderer/src/links.ts'
import { applyTemplateProperties, frontmatterProps, frontmatterTags, setProperty } from '../../../app/src/renderer/src/properties.ts'
import type { PropertyKind } from '../../../app/src/renderer/src/propertyTypes.ts'
import { fillTemplate } from '../../../app/src/renderer/src/templates.ts'
import {
  PROPERTY_TYPES,
  addTag,
  bulkSetProperty,
  deleteProperty,
  deleteTag,
  parseWranglerValue,
  renameProperty,
  renameTag,
  replacePropertyValue,
  sortTagTree,
  tagTree,
  vaultProperties,
} from '../../../app/src/renderer/src/vaultRefactor.ts'
import {
  applyCanvasJson,
  canvasEdges,
  canvasNodes,
  canvasProperties,
  canvasToJson,
  nodeText,
  setCanvasProperties,
  setCardText,
  type CanvasEdge,
  type CanvasNode,
  type Side,
} from '../../../shared/canvas.ts'
import { ToolError, type ToolDefinition } from '../protocol.ts'
import type { BedrockStore } from '../vault-store.ts'
import { bool, enumProp, jsonOut, num, optBool, optNum, optStr, optStrArr, reqStr, resolveExistingPath, schema, str, strArr, validateNewPath } from './helpers.ts'

function extractBaseBlock(markdown: string, index = 0): string | null {
  const blocks = [...markdown.matchAll(/(?:^|\n)(?:```|~~~)[ \t]*base[ \t]*\n([\s\S]*?)\n(?:```|~~~)[ \t]*(?=\n|$)/gi)].map((m) => m[1])
  return blocks[index] ?? null
}

function updateCanvasDoc(raw: string, mutate: (doc: Y.Doc) => unknown): { json: string; result: unknown } {
  const doc = new Y.Doc()
  applyCanvasJson(doc, raw)
  const result = mutate(doc)
  const json = canvasToJson(doc)
  doc.destroy()
  return { json, result }
}

export function dataViewTools(store: BedrockStore): ToolDefinition[] {
  return [
    {
      name: 'manage_properties',
      description: 'Управление свойствами (YAML frontmatter заметок или properties у .canvas): чтение, установка, удаление, список всех свойств хранилища с типами, переименование свойства по всему хранилищу и задание типа свойства в CRDT.',
      inputSchema: schema(
        {
          action: enumProp(['get', 'set', 'remove', 'list_all', 'rename_vault_wide', 'set_type'], 'Операция со свойствами'),
          path: str('Путь заметки или холста (для get, set, remove)'),
          key: str('Имя свойства'),
          value: { description: 'Новое значение свойства (строка, число, boolean, массив или объект — для set)' },
          new_key: str('Новое имя свойства (для rename_vault_wide)'),
          property_type: enumProp(['text', 'list', 'number', 'checkbox', 'date', 'datetime', 'tags'], 'Тип свойства (для set_type)'),
          dry_run: bool('Только предпросмотр без записи (для rename_vault_wide)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'list_all') {
          const notes = await store.allNotesWithText()
          const types = await store.getPropertyTypes()
          const list = vaultProperties(
            notes.map((n) => n.props),
            types,
          ).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          return jsonOut({ count: list.length, registeredTypes: types, properties: list })
        }
        if (action === 'set_type') {
          const key = reqStr(args, 'key').trim().toLowerCase()
          const kind = reqStr(args, 'property_type') as PropertyKind
          if (!(kind in PROPERTY_TYPES)) throw new ToolError(`Неизвестный тип свойства: ${kind}`)
          const meta = await store.getMetaDoc({ live: true })
          if (!meta?.writable) throw new ToolError('Для изменения общего реестра типов свойств требуется подключение WebSocket CRDT с правами записи.')
          meta.doc.getMap<string>('propertyTypes').set(key, kind)
          await store.flushSync()
          return jsonOut({ ok: true, key, type: kind })
        }
        if (action === 'rename_vault_wide') {
          const from = reqStr(args, 'key').trim()
          const to = reqStr(args, 'new_key').trim()
          const dryRun = optBool(args, 'dry_run') ?? false
          const notes = await store.allNotesWithText()
          const changed: string[] = []
          for (const n of notes) {
            const next = renameProperty(n.text, from, to)
            if (next !== n.text) {
              changed.push(n.path)
              if (!dryRun) await store.writeText(n.path, next)
            }
          }
          return jsonOut({ dryRun, from, to, filesUpdated: changed.length, files: changed })
        }

        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        if (path.toLowerCase().endsWith('.canvas')) {
          const raw = await store.readText(path)
          if (action === 'get') {
            const doc = new Y.Doc()
            applyCanvasJson(doc, raw)
            const props = canvasProperties(doc)
            doc.destroy()
            return jsonOut({ path, properties: props })
          }
          const key = reqStr(args, 'key').trim()
          const { json, result } = updateCanvasDoc(raw, (doc) => {
            const props = { ...canvasProperties(doc) }
            if (action === 'remove') delete props[key]
            else props[key] = args.value ?? null
            setCanvasProperties(doc, props)
            return props
          })
          await store.writeText(path, json)
          return jsonOut({ ok: true, path, properties: result })
        }

        const text = await store.readText(path)
        if (action === 'get') {
          return jsonOut({ path, properties: frontmatterProps(text) })
        }
        const key = reqStr(args, 'key').trim()
        const next = action === 'remove' ? deleteProperty(text, key) : setProperty(text, key, args.value ?? null)
        await store.writeText(path, next)
        return jsonOut({ ok: true, path, properties: frontmatterProps(next) })
      },
    },
    {
      name: 'manage_tags',
      description: 'Управление тегами по всему хранилищу: плоский список со счётчиками, дерево вложенных тегов (#a/b), добавление тега в заметку, массовое переименование и удаление тега (в frontmatter и тексте вне кода).',
      inputSchema: schema(
        {
          action: enumProp(['list', 'tree', 'add', 'rename', 'delete'], 'Операция с тегами'),
          sort: enumProp(['count', 'name'], 'Сортировка дерева/списка (по умолчанию count)'),
          path: str('Путь заметки (для add; опционально для delete)'),
          tag: str('Имя тега (без # или с #)'),
          new_tag: str('Новое имя тега (для rename)'),
          dry_run: bool('Только предпросмотр без записи (для rename, delete)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const notes = await store.allNotesWithText()
        if (action === 'list' || action === 'tree') {
          const sortBy = (optStr(args, 'sort') as 'count' | 'name' | undefined) ?? 'count'
          if (action === 'tree') {
            const tree = sortTagTree(
              tagTree(notes.map((n) => n.tags)),
              sortBy,
            )
            return jsonOut({ tree })
          }
          const counts = new Map<string, number>()
          for (const n of notes) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1)
          const list = [...counts.entries()]
            .map(([tag, count]) => ({ tag, count }))
            .sort((a, b) => (sortBy === 'count' ? b.count - a.count : 0) || a.tag.localeCompare(b.tag))
          return jsonOut({ totalUnique: list.length, tags: list })
        }
        if (action === 'add') {
          const path = await resolveExistingPath(store, reqStr(args, 'path'))
          const tag = reqStr(args, 'tag')
          const before = await store.readText(path)
          const after = addTag(before, tag)
          if (after !== before) await store.writeText(path, after)
          return jsonOut({ ok: true, path, changed: after !== before, tags: [...new Set([...frontmatterTags(after), ...inlineTags(after)])] })
        }
        const tag = reqStr(args, 'tag')
        const dryRun = optBool(args, 'dry_run') ?? false
        const onlyPath = optStr(args, 'path') ? await resolveExistingPath(store, optStr(args, 'path')!) : null
        const scopeNotes = onlyPath ? notes.filter((n) => n.path === onlyPath) : notes
        const updated: string[] = []
        if (action === 'rename') {
          const nextTag = reqStr(args, 'new_tag')
          for (const n of scopeNotes) {
            const next = renameTag(n.text, tag, nextTag)
            if (next !== n.text) {
              updated.push(n.path)
              if (!dryRun) await store.writeText(n.path, next)
            }
          }
          return jsonOut({ dryRun, from: tag, to: nextTag, filesUpdated: updated.length, files: updated })
        }
        for (const n of scopeNotes) {
          const next = deleteTag(n.text, tag)
          if (next !== n.text) {
            updated.push(n.path)
            if (!dryRun) await store.writeText(n.path, next)
          }
        }
        return jsonOut({ dryRun, deletedTag: tag, filesUpdated: updated.length, files: updated })
      },
    },
    {
      name: 'bulk_wrangle',
      description: 'Массовый рефакторинг (Wrangler): добавить/удалить тег, установить свойство (или только отсутствующим) или заменить значение свойства по всему хранилищу, папке, тегу или списку заметок.',
      inputSchema: schema(
        {
          action: enumProp(['add-tag', 'delete-tag', 'set-prop', 'replace-prop'], 'Массовое действие'),
          scope: enumProp(['all', 'folder', 'tag', 'paths'], 'Область действия (по умолчанию all)'),
          folder: str('Путь папки (при scope=folder)'),
          filter_tag: str('Тег фильтра (при scope=tag)'),
          paths: strArr('Явный список путей заметок (при scope=paths)'),
          tag: str('Тег (для add-tag / delete-tag)'),
          prop: str('Имя свойства (для set-prop / replace-prop)'),
          from_value: str('Искомое значение свойства (для replace-prop)'),
          value: str('Новое значение (строка, true/false, число, или через запятую при as_list=true; пусто удаляет)'),
          only_missing: bool('Устанавливать только если свойство отсутствует или пусто (для set-prop)'),
          as_list: bool('Разобрать value через запятую как YAML-список (для set-prop)'),
          dry_run: bool('Только предпросмотр затронутых заметок (по умолчанию false)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const scope = optStr(args, 'scope') ?? 'all'
        const dryRun = optBool(args, 'dry_run') ?? false
        let notes = await store.allNotesWithText()

        if (scope === 'folder') {
          const f = folderPrefix(reqStr(args, 'folder'))
          notes = notes.filter((n) => n.path.startsWith(f))
        } else if (scope === 'tag') {
          const t = reqStr(args, 'filter_tag').replace(/^#/, '').toLowerCase()
          notes = notes.filter((n) => n.tags.some((x) => x.toLowerCase() === t || x.toLowerCase().startsWith(`${t}/`)))
        } else if (scope === 'paths') {
          const set = new Set(optStrArr(args, 'paths') ?? [])
          notes = notes.filter((n) => set.has(n.path))
        }

        let transform: (text: string) => string
        if (action === 'add-tag' || action === 'delete-tag') {
          const clean = reqStr(args, 'tag').trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '')
          transform = action === 'add-tag' ? (t) => addTag(t, clean) : (t) => deleteTag(t, clean)
        } else if (action === 'set-prop') {
          const prop = reqStr(args, 'prop').trim()
          const val = parseWranglerValue(optStr(args, 'value') ?? '', optBool(args, 'as_list') ?? false)
          const mode = optBool(args, 'only_missing') ? 'missing' : 'overwrite'
          transform = (t) => bulkSetProperty(t, prop, val, mode)
        } else {
          const prop = reqStr(args, 'prop').trim()
          const fromVal = reqStr(args, 'from_value').trim()
          const val = parseWranglerValue(optStr(args, 'value') ?? '', false)
          transform = (t) => replacePropertyValue(t, prop, fromVal, val)
        }

        const affected: string[] = []
        for (const n of notes) {
          const next = transform(n.text)
          if (next !== n.text) {
            affected.push(n.path)
            if (!dryRun) await store.writeText(n.path, next)
          }
        }
        return jsonOut({ dryRun, action, scope, matchedNotes: notes.length, updatedNotes: affected.length, files: affected })
      },
    },
    {
      name: 'query_base',
      description: 'Выполняет любую базу Bedrock (.base файл, встроенный ```base блок в .md или переданный YAML) через движок формул/фильтров/группировки/итогов Bases и возвращает строки, колонки, группы (канбан/календарь/карта) и итоги.',
      inputSchema: schema({
        path: str('Путь к .base файлу или к .md заметке с блоком ```base'),
        yaml: str('Альтернатива path: сырой YAML базы для одноразового запроса'),
        block_index: num('Индекс ```base блока в заметке (0-based, по умолчанию 0)'),
        view_name: str('Имя вида из views (если не задано — первый вид)'),
        self_path: str('Путь заметки для контекста `this` (по умолчанию path, если это .md)'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        let rawYaml = optStr(args, 'yaml')
        let resolvedPath: string | undefined
        if (!rawYaml) {
          const rawPath = reqStr(args, 'path')
          resolvedPath = await resolveExistingPath(store, rawPath)
          const content = await store.readText(resolvedPath)
          if (resolvedPath.toLowerCase().endsWith('.base')) {
            rawYaml = content
          } else {
            const idx = optNum(args, 'block_index') ?? 0
            const blk = extractBaseBlock(content, idx)
            if (!blk) throw new ToolError(`Блок \`\`\`base #${idx} не найден в ${resolvedPath}`)
            rawYaml = blk
          }
        }
        const parsed = parseBase(rawYaml)
        if (parsed.error) throw new ToolError(parsed.error)
        const viewName = optStr(args, 'view_name')
        const view = viewName ? parsed.config.views.find((v) => v.name === viewName) : parsed.config.views[0]
        if (!view) throw new ToolError(`Вид «${viewName}» не найден. Доступны: ${parsed.config.views.map((v) => v.name).join(', ')}`)

        const fileInfos = await store.allBaseFiles()
        const resolveFn = linkResolver(fileInfos.map((f, i) => ({ id: String(i), path: f.path })))
        const selfPath = optStr(args, 'self_path') ?? (resolvedPath?.toLowerCase().endsWith('.md') ? resolvedPath : undefined)
        const self = selfPath ? fileInfos.find((f) => f.path === selfPath) : undefined
        const result = runView(parsed.config, view, {
          files: fileInfos,
          self,
          resolve: (t) => resolveFn(t, self?.path)?.path ?? null,
        })
        return jsonOut({
          view: { name: view.name, type: view.type },
          columns: result.columns,
          total: result.total,
          summaries: result.summaries,
          errors: result.errors,
          groups: result.groups.map((g) => ({
            key: g.key,
            summaries: g.summaries,
            rows: g.rows.map((r) => ({ path: r.file.path, values: r.values })),
          })),
        })
      },
    },
    {
      name: 'manage_base',
      description: 'Создание и редактирование баз (.base) и записей в них: создать .base файл, обновить свойство строки (ячейки), создать новую заметку-запись по схеме базы или настроить options/displayName колонки.',
      inputSchema: schema(
        {
          action: enumProp(['create', 'get_config', 'update_cell', 'create_record', 'set_property_options', 'set_view'], 'Действие с базой'),
          base_path: str('Путь к .base файлу'),
          note_path: str('Путь к заметке-строке (для update_cell) или имя новой записи (для create_record)'),
          folder: str('Папка для новой заметки-записи (для create_record)'),
          property: str('Имя свойства (для update_cell, set_property_options)'),
          value: { description: 'Новое значение свойства (для update_cell)' },
          options: strArr('Список вариантов выпадающего списка options (для set_property_options)'),
          display_name: str('Заголовок колонки (для set_property_options)'),
          view_name: str('Имя вида (по умолчанию первый вид)'),
          view_type: enumProp(['table', 'cards', 'list', 'kanban', 'calendar', 'map'], 'Тип вида (для create, set_view)'),
          filters: { description: 'Фильтр базы/вида (строка формулы или объект {and/or/not})' },
          columns: strArr('Список колонок order (например ["file.name", "status", "priority"])'),
          formulas: { description: 'Словарь формул { formulaName: "expr" }' },
          group_by: str('Свойство группировки (например для kanban)'),
          date_property: str('Свойство даты (для calendar)'),
          coordinates: str('Свойство координат (для map)'),
        },
        ['action', 'base_path'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'create') {
          const raw = reqStr(args, 'base_path')
          const path = validateNewPath(raw.toLowerCase().endsWith('.base') ? raw : `${raw}.base`)
          const view: BaseView = {
            type: (optStr(args, 'view_type') as ViewType | undefined) ?? 'table',
            name: optStr(args, 'view_name') ?? 'Таблица',
            ...(optStrArr(args, 'columns') ? { order: optStrArr(args, 'columns') } : {}),
            ...(optStr(args, 'group_by') ? { groupBy: { property: optStr(args, 'group_by')!, direction: 'ASC' } } : {}),
            ...(optStr(args, 'date_property') ? { dateProperty: optStr(args, 'date_property') } : {}),
            ...(optStr(args, 'coordinates') ? { coordinates: optStr(args, 'coordinates') } : {}),
          }
          const cfg: BaseConfig = {
            ...(args.filters !== undefined ? { filters: args.filters as Filter } : {}),
            ...(args.formulas && typeof args.formulas === 'object' ? { formulas: args.formulas as Record<string, string> } : {}),
            views: [view],
          }
          const yamlText = stringifyYaml(cfg)
          await store.writeText(path, yamlText)
          return jsonOut({ ok: true, path, config: cfg })
        }

        const basePath = await resolveExistingPath(store, reqStr(args, 'base_path'))
        const raw = await store.readText(basePath)
        const parsed = parseBase(raw)
        if (parsed.error) throw new ToolError(parsed.error)

        if (action === 'get_config') {
          return jsonOut({ path: basePath, config: parsed.config })
        }
        if (action === 'update_cell') {
          const notePath = await resolveExistingPath(store, reqStr(args, 'note_path'))
          const prop = reqStr(args, 'property').replace(/^note\./, '')
          const before = await store.readText(notePath)
          const after = setProperty(before, prop, args.value ?? null)
          await store.writeText(notePath, after)
          return jsonOut({ ok: true, notePath, property: prop, properties: frontmatterProps(after) })
        }
        if (action === 'create_record') {
          const name = safeNoteName(reqStr(args, 'note_path').replace(/\.md$/i, '')) || 'Новая запись'
          const folder = folderPrefix(optStr(args, 'folder') ?? basePath.slice(0, basePath.lastIndexOf('/') + 1))
          const desired = validateNewPath(`${folder}${name}.md`)
          const notePath = await store.freePath(desired)
          const viewName = optStr(args, 'view_name')
          const view = viewName ? parsed.config.views.find((v) => v.name === viewName) : parsed.config.views[0]
          const s = await store.getVaultSettings()
          let body = ''
          if (view?.template) {
            const tplPath = await store.resolvePath(view.template).catch(() => null)
            if (tplPath) {
              const filled = fillTemplate(await store.readText(tplPath), displayName(notePath), s)
              const applied = applyTemplateProperties('', filled)
              body = `${applied.noteText}${applied.body}`
            }
          }
          if (args.value && typeof args.value === 'object' && !Array.isArray(args.value)) {
            for (const [k, v] of Object.entries(args.value as Record<string, unknown>)) {
              body = setProperty(body, k, v)
            }
          }
          await store.writeText(notePath, body)
          return jsonOut({ ok: true, basePath, createdNote: notePath })
        }
        if (action === 'set_property_options') {
          const prop = reqStr(args, 'property').replace(/^note\./, '')
          const cfg = { ...parsed.config, properties: { ...(parsed.config.properties ?? {}) } }
          const cur = { ...(cfg.properties[prop] ?? {}) }
          if (optStr(args, 'display_name') !== undefined) cur.displayName = optStr(args, 'display_name')
          if (optStrArr(args, 'options') !== undefined) cur.options = optStrArr(args, 'options')
          cfg.properties[prop] = cur
          await store.writeText(basePath, stringifyYaml(cfg))
          return jsonOut({ ok: true, basePath, property: prop, config: cur })
        }

        // set_view
        const cfg = { ...parsed.config, views: [...parsed.config.views] }
        const viewName = optStr(args, 'view_name')
        const idx = viewName ? cfg.views.findIndex((v) => v.name === viewName) : 0
        const existing = idx >= 0 ? { ...cfg.views[idx] } : { type: 'table' as ViewType, name: viewName ?? 'Новый вид' }
        if (optStr(args, 'view_type')) existing.type = optStr(args, 'view_type') as ViewType
        if (optStrArr(args, 'columns')) existing.order = optStrArr(args, 'columns')
        if (args.filters !== undefined) existing.filters = args.filters as Filter
        if (optStr(args, 'group_by')) existing.groupBy = { property: optStr(args, 'group_by')!, direction: 'ASC' }
        if (optStr(args, 'date_property')) existing.dateProperty = optStr(args, 'date_property')
        if (optStr(args, 'coordinates')) existing.coordinates = optStr(args, 'coordinates')
        if (idx >= 0) cfg.views[idx] = existing
        else cfg.views.push(existing)
        await store.writeText(basePath, stringifyYaml(cfg))
        return jsonOut({ ok: true, basePath, view: existing })
      },
    },
    {
      name: 'read_canvas',
      description: 'Читает холст (.canvas, JSON Canvas 1.0) в структурированном виде: узлы (text/file/link/group с текстом), связи (edges) и свойства холста.',
      inputSchema: schema({ path: str('Путь к .canvas файлу') }, ['path']),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const raw = await store.readText(path)
        const doc = new Y.Doc()
        applyCanvasJson(doc, raw)
        const nodes = [...canvasNodes(doc).values()].map((n) => (n.type === 'text' ? { ...n, text: nodeText(doc, n) } : n))
        const edges = [...canvasEdges(doc).values()]
        const properties = canvasProperties(doc)
        doc.destroy()
        return jsonOut({ path, nodeCount: nodes.length, edgeCount: edges.length, properties, nodes, edges })
      },
    },
    {
      name: 'edit_canvas',
      description: 'Структурированное редактирование холста (.canvas): добавление/изменение/удаление узлов (text/file/link/group) и связей (edges), свойств холста и авто-раскладка (align/distribute/arrange). Создаёт холст при create=true.',
      inputSchema: schema(
        {
          path: str('Путь к .canvas файлу'),
          create: bool('Создать новый .canvas файл, если он ещё не существует'),
          add_nodes: { type: 'array', description: 'Массив узлов для добавления: [{id?, type: text|file|link|group, x, y, width?, height?, text?, file?, subpath?, url?, label?, color?, aspect?}]' },
          update_nodes: { type: 'array', description: 'Массив частичных обновлений узлов по id: [{id, x?, y?, width?, height?, text?, file?, url?, label?, color?}]' },
          remove_node_ids: strArr('ID узлов для удаления (связанные стрелки удаляются автоматически)'),
          add_edges: { type: 'array', description: 'Массив связей для добавления: [{id?, fromNode, toNode, fromSide?, toSide?, fromEnd?, toEnd?, color?, label?, style?}]' },
          update_edges: { type: 'array', description: 'Массив обновлений связей по id' },
          remove_edge_ids: strArr('ID связей для удаления'),
          properties: { description: 'Если передан — устанавливает свойства холста (объединяется с текущими, null удаляет ключ)' },
          layout_node_ids: strArr('ID узлов для раскладки (если не заданы — все узлы)'),
          align_mode: enumProp(['left', 'right', 'top', 'bottom', 'hcenter', 'vcenter'], 'Выравнивание узлов'),
          distribute_axis: enumProp(['x', 'y'], 'Равномерное распределение узлов по оси'),
          arrange_mode: enumProp(['row', 'column', 'grid'], 'Упорядочить узлы в ряд, колонку или сетку'),
          arrange_gap: num('Зазор при arrange_mode в пикселях (по умолчанию 40)'),
        },
        ['path'],
      ),
      handler: async (args) => {
        const rawPath = reqStr(args, 'path')
        const normalizedPath = validateNewPath(rawPath.toLowerCase().endsWith('.canvas') ? rawPath : `${rawPath}.canvas`)
        const exists = await store.fileExists(normalizedPath)
        if (!exists && !optBool(args, 'create')) throw await store.missingFileError(normalizedPath)
        const raw = exists ? await store.readText(normalizedPath) : '{"nodes":[],"edges":[]}'

        const { json, result } = updateCanvasDoc(raw, (doc) => {
          const nodes = canvasNodes(doc)
          const edges = canvasEdges(doc)
          const addedNodes: string[] = []
          const addedEdges: string[] = []

          if (Array.isArray(args.add_nodes)) {
            for (const item of args.add_nodes as Partial<CanvasNode>[]) {
              const id = item.id || crypto.randomUUID().slice(0, 12)
              const type = item.type ?? (item.file ? 'file' : item.url ? 'link' : 'text')
              const node: CanvasNode = {
                id,
                type,
                x: Number(item.x ?? 0),
                y: Number(item.y ?? 0),
                width: Number(item.width ?? (type === 'group' ? 420 : 280)),
                height: Number(item.height ?? (type === 'group' ? 280 : 140)),
                ...(item.color ? { color: String(item.color) } : {}),
                ...(item.file ? { file: String(item.file) } : {}),
                ...(item.subpath ? { subpath: String(item.subpath) } : {}),
                ...(item.url ? { url: String(item.url) } : {}),
                ...(item.label ? { label: String(item.label) } : {}),
                ...(item.aspect ? { aspect: item.aspect } : {}),
                ...(item.background ? { background: String(item.background) } : {}),
                ...(item.backgroundStyle ? { backgroundStyle: item.backgroundStyle } : {}),
                z: nodes.size,
              }
              nodes.set(id, node)
              if (type === 'text') setCardText(doc, id, String(item.text ?? ''))
              addedNodes.push(id)
            }
          }

          if (Array.isArray(args.update_nodes)) {
            for (const patch of args.update_nodes as Partial<CanvasNode>[]) {
              if (!patch.id) continue
              const prev = nodes.get(patch.id)
              if (!prev) throw new ToolError(`Узел холста не найден: ${patch.id}`)
              const { text, ...rest } = patch
              nodes.set(patch.id, { ...prev, ...rest })
              if (prev.type === 'text' && text !== undefined) setCardText(doc, patch.id, String(text))
            }
          }

          const rmNodes = optStrArr(args, 'remove_node_ids') ?? []
          if (rmNodes.length) {
            const rmSet = new Set(rmNodes)
            for (const id of rmSet) nodes.delete(id)
            for (const [eid, e] of [...edges.entries()]) {
              if (rmSet.has(e.fromNode) || rmSet.has(e.toNode)) edges.delete(eid)
            }
          }

          if (Array.isArray(args.add_edges)) {
            for (const item of args.add_edges as Partial<CanvasEdge>[]) {
              if (!item.fromNode || !item.toNode) throw new ToolError('Каждая связь в add_edges требует fromNode и toNode')
              if (!nodes.has(item.fromNode) || !nodes.has(item.toNode)) {
                throw new ToolError(`Связь ссылается на несуществующий узел: ${item.fromNode} -> ${item.toNode}`)
              }
              const id = item.id || crypto.randomUUID().slice(0, 12)
              edges.set(id, {
                id,
                fromNode: item.fromNode,
                toNode: item.toNode,
                fromSide: (item.fromSide as Side | undefined) ?? 'right',
                toSide: (item.toSide as Side | undefined) ?? 'left',
                fromEnd: item.fromEnd ?? 'none',
                toEnd: item.toEnd ?? 'arrow',
                ...(item.color ? { color: String(item.color) } : {}),
                ...(item.label ? { label: String(item.label) } : {}),
                ...(item.style ? { style: item.style } : {}),
              })
              addedEdges.push(id)
            }
          }

          if (Array.isArray(args.update_edges)) {
            for (const patch of args.update_edges as Partial<CanvasEdge>[]) {
              if (!patch.id) continue
              const prev = edges.get(patch.id)
              if (!prev) throw new ToolError(`Связь холста не найдена: ${patch.id}`)
              edges.set(patch.id, { ...prev, ...patch })
            }
          }

          for (const eid of optStrArr(args, 'remove_edge_ids') ?? []) edges.delete(eid)

          if (args.properties && typeof args.properties === 'object' && !Array.isArray(args.properties)) {
            const nextProps = { ...canvasProperties(doc) }
            for (const [k, v] of Object.entries(args.properties as Record<string, unknown>)) {
              if (v === null) delete nextProps[k]
              else nextProps[k] = v
            }
            setCanvasProperties(doc, nextProps)
          }

          const layoutIds = optStrArr(args, 'layout_node_ids')
          const boxes: Box[] = [...nodes.values()]
            .filter((n) => !layoutIds || layoutIds.includes(n.id))
            .map((n) => ({ id: n.id, x: n.x, y: n.y, width: n.width, height: n.height }))
          const applyPositions = (posMap: Map<string, { x: number; y: number }>) => {
            for (const [id, pos] of posMap) {
              const prev = nodes.get(id)
              if (prev) nodes.set(id, { ...prev, x: pos.x, y: pos.y })
            }
          }
          if (boxes.length) {
            if (optStr(args, 'align_mode')) applyPositions(align(boxes, optStr(args, 'align_mode') as Align))
            if (optStr(args, 'distribute_axis')) applyPositions(distribute(boxes, optStr(args, 'distribute_axis') as 'x' | 'y'))
            if (optStr(args, 'arrange_mode')) {
              applyPositions(arrange(boxes, optStr(args, 'arrange_mode') as 'row' | 'column' | 'grid', optNum(args, 'arrange_gap') ?? 40))
            }
          }
          return { addedNodes, addedEdges, nodeCount: nodes.size, edgeCount: edges.size }
        })

        await store.writeText(normalizedPath, json)
        return jsonOut({ ok: true, path: normalizedPath, ...(result as object) })
      },
    },
  ]
}
