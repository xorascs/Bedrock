// Tools for vault status, vault switching, desktop URI control, files, folders, trash, and attachments.
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { attachmentFolderFor, baseName, folderPrefix, newNoteFolder } from '../../../app/src/renderer/src/fileOps.ts'
import { displayName, orphanedAttachments } from '../../../app/src/renderer/src/links.ts'
import { fillTemplate } from '../../../app/src/renderer/src/templates.ts'
import { ToolError, type ToolDefinition } from '../protocol.ts'
import { docKindOf, type BedrockStore, type FileKind } from '../vault-store.ts'
import { bool, enumProp, jsonOut, num, optBool, optNum, optStr, reqStr, resolveExistingPath, schema, splitLinesWithNumbers, str, validateNewPath } from './helpers.ts'
import { extractSection } from '../../../app/src/renderer/src/links.ts'
import { readFrontmatter } from '../../../app/src/renderer/src/properties.ts'
import { frontmatterProps, frontmatterTags } from '../../../app/src/renderer/src/properties.ts'
import { inlineTags, linkTargets, resolveLink } from '../../../app/src/renderer/src/links.ts'

export function vaultFileTools(store: BedrockStore): ToolDefinition[] {
  return [
    {
      name: 'vault_status',
      description: 'Возвращает текущее активное хранилище Bedrock, доступные каналы (локальная папка, REST API, WebSocket CRDT, папка Unity, .obsidian), статистику файлов и настройки.',
      inputSchema: schema({}),
      annotations: { readOnlyHint: true },
      handler: async () => {
        const files = await store.listFiles({ includeExcluded: true }).catch(() => [])
        const folders = await store.listFolders().catch(() => [])
        const settings = await store.getVaultSettings().catch(() => null)
        const counts = { total: files.length, notes: 0, bases: 0, canvases: 0, attachments: 0, other: 0 }
        for (const f of files) {
          if (f.kind === 'note') counts.notes++
          else if (f.kind === 'base') counts.bases++
          else if (f.kind === 'canvas') counts.canvases++
          else if (f.kind === 'attachment') counts.attachments++
          else counts.other++
        }
        return jsonOut({
          vaultPath: store.vaultPath,
          vaultId: store.vaultId,
          serverUrl: store.serverUrl,
          userName: store.userName,
          unityRoot: store.unityRoot,
          capabilities: {
            localDisk: store.hasLocal,
            obsidianFolder: await store.hasObsidianFolder(),
            restApi: store.hasRest,
            websocketCrdt: store.hasSync,
            unityExport: Boolean(store.unityRoot),
          },
          counts,
          folderCount: folders.length,
          settings,
        })
      },
    },
    {
      name: 'list_vaults',
      description: 'Список всех хранилищ Bedrock из конфигурации на компьютере; опционально переключает текущее активное хранилище для последующих вызовов MCP.',
      inputSchema: schema({
        switch_to: str('Опционально: id, vaultId или label хранилища (либо путь к папке vault_path) для переключения контекста MCP'),
        vault_path: str('Опционально: явный путь к локальной папке хранилища при переключении'),
      }),
      handler: async (args) => {
        const target = optStr(args, 'switch_to')
        const vaultPath = optStr(args, 'vault_path')
        if (target || vaultPath) {
          await store.switchVault({ vault: target, vaultPath })
        }
        const cfg = store.listConfiguredVaults()
        return jsonOut({
          ...cfg,
          current: {
            vaultPath: store.vaultPath,
            vaultId: store.vaultId,
            serverUrl: store.serverUrl,
            unityRoot: store.unityRoot,
          },
        })
      },
    },
    {
      name: 'app_open_uri',
      description: 'Управляет окном десктопного приложения Bedrock через схему bedrock:// (open, new, daily, unique, search, choose-vault), либо открывает/показывает файл в ОС.',
      inputSchema: schema(
        {
          action: enumProp(['open', 'new', 'daily', 'unique', 'search', 'choose-vault', 'reveal_in_os', 'open_external'], 'Действие окна или ОС'),
          file: str('Путь файла или заметки (для open, new, reveal_in_os, open_external)'),
          heading: str('Заголовок или ^block-id для перехода (для open)'),
          pane_type: enumProp(['tab', 'split', 'window'], 'Где открыть вкладку: tab, split, window'),
          content: str('Содержимое для action=new'),
          folder: str('Папка для action=new'),
          query: str('Поисковый запрос для action=search'),
          vault: str('Идентификатор/имя хранилища (по умолчанию текущее)'),
          append: bool('Дописать в существующую заметку (для new)'),
          overwrite: bool('Перезаписать заметку (для new)'),
          silent: bool('Создать без фокусировки новой вкладки (для new)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const file = optStr(args, 'file')
        if (action === 'reveal_in_os') {
          if (!file) throw new ToolError('Укажите file для reveal_in_os')
          const resolved = await resolveExistingPath(store, file)
          const abs = await store.revealFileInOs(resolved)
          return jsonOut({ ok: true, action, path: resolved, osPath: abs })
        }
        if (action === 'open_external') {
          if (!file) throw new ToolError('Укажите file для open_external')
          const resolved = await resolveExistingPath(store, file)
          const abs = await store.openFileExternal(resolved)
          return jsonOut({ ok: true, action, path: resolved, osPath: abs })
        }
        const params = new URLSearchParams()
        const vault = optStr(args, 'vault') ?? store.vaultId ?? undefined
        if (vault && action !== 'choose-vault') params.set('vault', vault)
        if (action === 'open') {
          if (!file) throw new ToolError('Укажите file для bedrock://open')
          params.set('file', file)
          const heading = optStr(args, 'heading')
          if (heading) params.set('heading', heading)
          const pane = optStr(args, 'pane_type')
          if (pane) params.set('paneType', pane)
        } else if (action === 'new') {
          if (file) params.set('name', file)
          const folder = optStr(args, 'folder')
          const content = optStr(args, 'content')
          const pane = optStr(args, 'pane_type')
          if (folder) params.set('folder', folder)
          if (content !== undefined) params.set('content', content)
          if (pane) params.set('paneType', pane)
          if (optBool(args, 'append')) params.set('append', 'true')
          if (optBool(args, 'overwrite')) params.set('overwrite', 'true')
          if (optBool(args, 'silent')) params.set('silent', 'true')
        } else if (action === 'search') {
          params.set('query', optStr(args, 'query') ?? '')
        }
        const qs = params.toString()
        const uri = `bedrock://${action}${qs ? `?${qs}` : ''}`
        await store.openExternalUri(uri)
        return jsonOut({ ok: true, uri })
      },
    },
    {
      name: 'list_files',
      description: 'Список файлов хранилища (.md заметки, .base базы, .canvas холсты, вложения) с фильтрами по папке, типу и подстроке пути.',
      inputSchema: schema({
        folder: str('Только файлы внутри этой папки, например "Проекты"'),
        kind: enumProp(['all', 'note', 'base', 'canvas', 'attachment', 'other'], 'Фильтр по типу файла'),
        pattern: str('Фильтр: подстрока в пути (без учёта регистра)'),
        include_excluded: bool('Включать исключённые файлы (из настройки excludedFiles)'),
        limit: num('Максимум возвращаемых файлов (по умолчанию 500)'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const folder = optStr(args, 'folder')
        const kind = (optStr(args, 'kind') as FileKind | 'all' | undefined) ?? 'all'
        const pattern = optStr(args, 'pattern')?.toLowerCase()
        const includeExcluded = optBool(args, 'include_excluded') ?? false
        const limit = optNum(args, 'limit') ?? 500
        let files = await store.listFiles({ folder, kind, includeExcluded })
        if (pattern) files = files.filter((f) => f.path.toLowerCase().includes(pattern))
        const total = files.length
        const sliced = files.slice(0, Math.max(1, limit))
        return jsonOut({ total, shown: sliced.length, files: sliced })
      },
    },
    {
      name: 'list_folders',
      description: 'Список всех папок в хранилище (включая пустые папки).',
      inputSchema: schema({}),
      annotations: { readOnlyHint: true },
      handler: async () => jsonOut({ folders: await store.listFolders() }),
    },
    {
      name: 'read_file',
      description: 'Читает содержимое заметки (.md), базы (.base), холста (.canvas) или publish.css. Поддерживает чтение раздела (#Heading / ^block-id), диапазона строк, нумерацию строк и извлечение метаданных.',
      inputSchema: schema(
        {
          path: str('Путь к файлу или имя заметки (поддерживает разрешение по имени как [[Заметка]])'),
          section: str('Опционально: прочитать только раздел "#Заголовок", "#H1#H2" или блок "^block-id"'),
          start_line: num('Начальная строка (1-based)'),
          end_line: num('Конечная строка (1-based)'),
          with_line_numbers: bool('Добавить номера строк перед каждой строкой'),
          include_metadata: bool('Вернуть frontmatter-свойства, теги, исходящие ссылки и число слов'),
        },
        ['path'],
      ),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const raw = await store.readText(path)
        const section = optStr(args, 'section')
        let body = raw
        if (section) {
          const contentWithoutFm = raw.slice(readFrontmatter(raw)?.end ?? 0)
          const extracted = extractSection(contentWithoutFm, section)
          if (extracted === null) throw new ToolError(`Раздел или блок «${section}» не найден в ${path}`)
          body = extracted
        }
        const slice = splitLinesWithNumbers(
          body,
          optNum(args, 'start_line') ?? 1,
          optNum(args, 'end_line'),
          optBool(args, 'with_line_numbers') ?? false,
        )
        const out: Record<string, unknown> = {
          path,
          kind: docKindOf(path) ?? 'css',
          totalLines: slice.totalLines,
          startLine: slice.startLine,
          endLine: slice.endLine,
          content: slice.text,
        }
        if (optBool(args, 'include_metadata') && docKindOf(path) === 'note') {
          const allFiles = await store.listFiles({ includeExcluded: true })
          const fileRefs = allFiles.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
          const outgoing = linkTargets(raw).map((t) => ({
            raw: t,
            resolved: resolveLink(t, fileRefs, path)?.path ?? null,
          }))
          const words = raw.trim() ? raw.trim().split(/\s+/).length : 0
          out.metadata = {
            properties: frontmatterProps(raw),
            tags: [...new Set([...frontmatterTags(raw), ...inlineTags(raw)])],
            outgoingLinks: outgoing,
            words,
            chars: raw.length,
          }
        }
        return jsonOut(out)
      },
    },
    {
      name: 'write_file',
      description: 'Создаёт новый или полностью перезаписывает файл (.md, .base, .canvas, publish.css). При открытом Bedrock изменения сразу синхронизируются с клиентами.',
      inputSchema: schema(
        {
          path: str('Путь в хранилище, например "Проекты/Спека.md"'),
          content: str('Полный новый текст файла'),
          apply_default_template: bool('Если создаётся новый .md и задан шаблон newNoteTemplate — подставить его перед content'),
        },
        ['path', 'content'],
      ),
      handler: async (args) => {
        const path = validateNewPath(reqStr(args, 'path'))
        let content = optStr(args, 'content') ?? ''
        const exists = await store.fileExists(path)
        if (!exists && optBool(args, 'apply_default_template') && path.toLowerCase().endsWith('.md')) {
          const s = await store.getVaultSettings()
          if (s.newNoteTemplate) {
            const tplPath = await store.resolvePath(s.newNoteTemplate).catch(() => null)
            if (tplPath) {
              const tpl = fillTemplate(await store.readText(tplPath), displayName(path), s)
              content = content ? `${tpl.trimEnd()}\n\n${content}` : tpl
            }
          }
        }
        const res = await store.writeText(path, content)
        return jsonOut({ ok: true, path, created: res.created, bytes: Buffer.byteLength(content, 'utf8') })
      },
    },
    {
      name: 'edit_file',
      description: 'Точечное редактирование заметки/базы/CSS без перезаписи всего файла: точная замена фрагмента, замена диапазона строк, append, prepend (после frontmatter) или вставка в раздел заголовка.',
      inputSchema: schema(
        {
          path: str('Путь к файлу (.md, .base, publish.css)'),
          mode: enumProp(['replace_exact', 'replace_lines', 'append', 'prepend', 'insert_at_heading'], 'Режим правки'),
          old_text: str('Точный существующий фрагмент текста (для mode=replace_exact)'),
          new_text: str('Новый текст (для replace_exact, replace_lines) или вставляемый текст (для append, prepend, insert_at_heading)'),
          replace_all: bool('Заменить все вхождения old_text (для replace_exact)'),
          start_line: num('Начальная строка 1-based (для replace_lines)'),
          end_line: num('Конечная строка 1-based (для replace_lines; если опущена, равна start_line)'),
          heading: str('Текст заголовка, например "## Задачи" или "Задачи" (для insert_at_heading)'),
          position: enumProp(['start', 'end'], 'Куда вставить внутри раздела заголовка: в начало или в конец (по умолчанию end)'),
        },
        ['path', 'mode'],
      ),
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        if (docKindOf(path) === 'canvas') throw new ToolError('Для правки .canvas используйте инструмент edit_canvas.')
        const mode = reqStr(args, 'mode')
        const before = await store.readText(path)
        let after = before

        if (mode === 'replace_exact') {
          const oldText = optStr(args, 'old_text')
          const newText = optStr(args, 'new_text') ?? ''
          if (!oldText) throw new ToolError('Укажите old_text для mode=replace_exact')
          const count = before.split(oldText).length - 1
          if (count === 0) throw new ToolError(`Фрагмент old_text не найден в ${path}`)
          if (count > 1 && !optBool(args, 'replace_all')) {
            throw new ToolError(`Найдено ${count} вхождений old_text в ${path}. Уточните контекст или передайте replace_all: true`)
          }
          after = optBool(args, 'replace_all') ? before.split(oldText).join(newText) : before.replace(oldText, newText)
        } else if (mode === 'replace_lines') {
          const start = optNum(args, 'start_line')
          if (!start || start < 1) throw new ToolError('Укажите start_line >= 1')
          const end = optNum(args, 'end_line') ?? start
          const newText = optStr(args, 'new_text') ?? ''
          const lines = before.split('\n')
          if (start > lines.length + 1 || end < start - 1) throw new ToolError(`Некорректный диапазон строк ${start}..${end} (всего строк: ${lines.length})`)
          const replacementLines = newText === '' ? [] : newText.split('\n')
          lines.splice(start - 1, Math.max(0, end - start + 1), ...replacementLines)
          after = lines.join('\n')
        } else if (mode === 'append') {
          const text = optStr(args, 'new_text') ?? ''
          after = before + (before && text && !before.endsWith('\n') ? '\n' : '') + text
        } else if (mode === 'prepend') {
          const text = optStr(args, 'new_text') ?? ''
          const fmEnd = readFrontmatter(before)?.end ?? 0
          const head = before.slice(0, fmEnd)
          const body = before.slice(fmEnd).replace(/^\n+/, '')
          after = `${head}${text}${text.endsWith('\n') ? '' : '\n'}${body ? `\n${body}` : ''}`
        } else if (mode === 'insert_at_heading') {
          const headingQuery = reqStr(args, 'heading').replace(/^#+\s*/, '').trim().toLowerCase()
          const content = optStr(args, 'new_text') ?? ''
          const pos = optStr(args, 'position') ?? 'end'
          const lines = before.split('\n')
          let foundIdx = -1
          let foundLevel = 0
          for (let i = 0; i < lines.length; i++) {
            const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[i])
            if (m && m[2].replace(/\s+\^[\w-]+$/, '').trim().toLowerCase() === headingQuery) {
              foundIdx = i
              foundLevel = m[1].length
              break
            }
          }
          if (foundIdx < 0) throw new ToolError(`Заголовок «${headingQuery}» не найден в ${path}`)
          let endIdx = lines.length
          for (let i = foundIdx + 1; i < lines.length; i++) {
            const m = /^(#{1,6})\s+/.exec(lines[i])
            if (m && m[1].length <= foundLevel) {
              endIdx = i
              break
            }
          }
          const insertAt = pos === 'start' ? foundIdx + 1 : endIdx
          const insertLines = content.split('\n')
          if (pos === 'end' && insertAt > foundIdx + 1 && lines[insertAt - 1].trim() === '') {
            lines.splice(insertAt - 1, 0, ...insertLines)
          } else {
            lines.splice(insertAt, 0, ...insertLines)
          }
          after = lines.join('\n')
        } else {
          throw new ToolError(`Неизвестный mode: ${mode}`)
        }

        if (after !== before) await store.writeText(path, after)
        return jsonOut({ ok: true, path, changed: after !== before, lines: after.split('\n').length })
      },
    },
    {
      name: 'create_note',
      description: 'Создаёт новую заметку (.md), холст (.canvas) или базу (.base) с учётом настроек хранилища (newNoteLocation, newNoteFolder, newNoteTemplate) и подбором свободного имени.',
      inputSchema: schema({
        name: str('Имя файла (без расширения или с расширением). Если не задано — "Untitled"'),
        folder: str('Папка (если не задана — используется настройка newNoteLocation / newNoteFolder)'),
        from_path: str('Путь текущей заметки (используется при newNoteLocation="current")'),
        kind: enumProp(['note', 'canvas', 'base'], 'Тип документа (по умолчанию note)'),
        content: str('Начальное содержимое (поверх или вместо шаблона)'),
        template: str('Путь или имя шаблона из хранилища (если не задан, берётся newNoteTemplate)'),
      }),
      handler: async (args) => {
        const kind = (optStr(args, 'kind') as 'note' | 'canvas' | 'base' | undefined) ?? 'note'
        const ext = kind === 'note' ? 'md' : kind
        const s = await store.getVaultSettings()
        const folder = optStr(args, 'folder') !== undefined ? folderPrefix(optStr(args, 'folder')!) : newNoteFolder(s, optStr(args, 'from_path'))
        let rawName = optStr(args, 'name')?.trim() || 'Untitled'
        if (!rawName.toLowerCase().endsWith(`.${ext}`)) rawName += `.${ext}`
        const desired = validateNewPath(`${folder}${rawName}`)
        const path = await store.freePath(desired)

        let body = optStr(args, 'content')
        if (body === undefined) {
          if (kind === 'base') {
            body = 'views:\n  - type: table\n    name: Таблица\n'
          } else if (kind === 'canvas') {
            body = '{\n\t"nodes": [],\n\t"edges": []\n}'
          } else {
            const tplRef = optStr(args, 'template') ?? s.newNoteTemplate
            if (tplRef) {
              const tplPath = await store.resolvePath(tplRef).catch(() => null)
              body = tplPath ? fillTemplate(await store.readText(tplPath), displayName(path), s) : ''
            } else {
              body = ''
            }
          }
        }
        await store.writeText(path, body)
        return jsonOut({ ok: true, path, kind })
      },
    },
    {
      name: 'duplicate_file',
      description: 'Создаёт копию любого файла (заметки, базы, холста или вложения) рядом со свободным именем "Name 1.ext".',
      inputSchema: schema({ path: str('Путь к исходному файлу') }, ['path']),
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const copyPath = await store.freePath(path)
        if (docKindOf(path)) {
          await store.writeText(copyPath, await store.readText(path))
        } else {
          await store.writeBytes(copyPath, await store.readBytes(path))
        }
        return jsonOut({ ok: true, source: path, copy: copyPath })
      },
    },
    {
      name: 'rename_file',
      description: 'Переименовывает или перемещает файл с автоматическим обновлением всех внутренних ссылок ([[...]], ![[...]], [text](...), .base и .canvas) по всему хранилищу.',
      inputSchema: schema(
        {
          path: str('Текущий путь файла (или имя заметки)'),
          new_path: str('Новый полный путь файла (например "Архив/Идея.md")'),
          to_folder: str('Альтернатива new_path: перенести в эту папку с сохранением имени файла'),
          update_links: bool('Автоматически обновить ссылки во всех заметках/базах/холстах (по умолчанию true)'),
        },
        ['path'],
      ),
      handler: async (args) => {
        const fromPath = await resolveExistingPath(store, reqStr(args, 'path'))
        let target = optStr(args, 'new_path')
        const toFolder = optStr(args, 'to_folder')
        if (!target && toFolder === undefined) throw new ToolError('Укажите new_path или to_folder')
        if (!target) target = `${folderPrefix(toFolder!)}${baseName(fromPath)}`
        const ext = fromPath.includes('.') ? fromPath.slice(fromPath.lastIndexOf('.')) : ''
        if (ext && !target.toLowerCase().endsWith(ext.toLowerCase())) target += ext
        const toPath = validateNewPath(target)
        if (fromPath === toPath) return jsonOut({ ok: true, from: fromPath, to: toPath, updatedFiles: 0, files: [] })
        if (await store.fileExists(toPath)) throw new ToolError(`Файл с таким путём уже существует: ${toPath}`)

        const shouldRelink = optBool(args, 'update_links') ?? true
        const relinked = shouldRelink ? await store.relinkReferences(fromPath, toPath) : { updatedFiles: 0, files: [] }
        await store.renameRawFile(fromPath, toPath)
        return jsonOut({ ok: true, from: fromPath, to: toPath, ...relinked })
      },
    },
    {
      name: 'manage_folder',
      description: 'Управление папками: создание пустых папок, переименование/перемещение папки (с обновлением всех ссылок, folder-notes и фильтров file.inFolder в .base) и удаление папки в корзину.',
      inputSchema: schema(
        {
          action: enumProp(['create', 'rename', 'move', 'delete'], 'Действие с папкой'),
          folder: str('Путь папки, например "Проекты/2026"'),
          new_folder: str('Новый путь папки (для rename) или родительская папка назначения (для move)'),
        },
        ['action', 'folder'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const from = folderPrefix(reqStr(args, 'folder'))
        if (!from) throw new ToolError('Укажите непустой путь папки')

        if (action === 'create') {
          const created = await store.createFolder(from)
          return jsonOut({ ok: true, folder: created })
        }
        if (action === 'delete') {
          const files = (await store.listFiles({ includeExcluded: true })).filter((f) => f.path.startsWith(from))
          for (const f of files) await store.deleteFile(f.path)
          return jsonOut({ ok: true, deletedFolder: from, deletedFiles: files.map((f) => f.path) })
        }

        const rawTarget = reqStr(args, 'new_folder')
        const to = action === 'move' ? `${folderPrefix(rawTarget)}${baseName(from)}/` : folderPrefix(rawTarget)
        if (!to) throw new ToolError('Укажите целевую папку new_folder')
        if (to === from) return jsonOut({ ok: true, from, to, movedFiles: 0 })
        if (to.startsWith(from)) throw new ToolError('Нельзя переместить папку внутрь неё самой')

        const files = await store.listFiles({ includeExcluded: true })
        const moving = files.filter((f) => f.path.startsWith(from))
        const oldName = baseName(from)
        const newName = baseName(to)
        const oldFolderNote = oldName !== newName ? moving.find((n) => n.path.toLowerCase() === `${from}${oldName}.md`.toLowerCase()) : undefined
        const targetFolderNote = `${to}${newName}.md`
        const keepSameNameNote =
          oldFolderNote && !moving.some((n) => n.path !== oldFolderNote.path && (to + n.path.slice(from.length)).toLowerCase() === targetFolderNote.toLowerCase())

        const moved: { from: string; to: string }[] = []
        const updatedLinksIn = new Set<string>()
        for (const f of moving) {
          const nextPath = validateNewPath(f === oldFolderNote && keepSameNameNote ? targetFolderNote : to + f.path.slice(from.length))
          const res = await store.relinkReferences(f.path, nextPath)
          res.files.forEach((p) => updatedLinksIn.add(p))
          await store.renameRawFile(f.path, nextPath)
          moved.push({ from: f.path, to: nextPath })
        }
        if (!moving.length) await store.createFolder(to)
        const baseUpdated = await store.relinkBaseFolders(from, to)
        baseUpdated.forEach((p) => updatedLinksIn.add(p))
        return jsonOut({ ok: true, from, to, movedFiles: moved.length, moved, updatedLinksIn: [...updatedLinksIn] })
      },
    },
    {
      name: 'manage_trash',
      description: 'Удаление файла в корзину (с проверкой осиротевших вложений), просмотр корзины и восстановление удалённых файлов.',
      inputSchema: schema(
        {
          action: enumProp(['delete_file', 'list', 'restore'], 'Действие с корзиной'),
          path: str('Путь файла (для delete_file)'),
          id_or_path: str('ID записи из list или путь файла (для restore)'),
        },
        ['action'],
      ),
      annotations: { destructiveHint: true },
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'list') {
          return jsonOut({ items: await store.listTrash() })
        }
        if (action === 'restore') {
          const idOrPath = reqStr(args, 'id_or_path')
          const restored = await store.restoreFromTrash(idOrPath)
          return jsonOut({ ok: true, ...restored })
        }
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const allFiles = await store.listFiles({ includeExcluded: true })
        const docs = allFiles.filter((f) => f.kind === 'note' || f.kind === 'base' || f.kind === 'canvas')
        const otherTexts: string[] = []
        for (const d of docs) {
          if (d.path !== path) otherTexts.push(await store.readText(d.path))
        }
        const removedText = docKindOf(path) ? await store.readText(path) : ''
        const fileRefs = allFiles.map((f, i) => ({ id: f.id ?? f.path, path: f.path, ...(f.kind === 'attachment' ? { hash: 'att' } : {}) }))
        const orphanIds = docKindOf(path) ? orphanedAttachments([{ path, text: removedText }], otherTexts, fileRefs) : []
        const orphans = orphanIds.map((id) => fileRefs.find((f) => f.id === id)?.path).filter(Boolean)
        const res = await store.deleteFile(path)
        return jsonOut({ ok: true, deleted: path, ...res, orphanAttachments: orphans })
      },
    },
    {
      name: 'manage_attachments',
      description: 'Работа с вложениями (картинки, PDF, аудио, видео): сохранение из base64 или локального файла с учётом attachmentLocation, чтение метаданных/base64 и поиск неиспользуемых вложений.',
      inputSchema: schema(
        {
          action: enumProp(['save', 'read_info', 'read_base64', 'find_orphans'], 'Операция над вложением'),
          path: str('Путь вложения в хранилище (для read_info, read_base64, или целевое имя для save)'),
          source_os_path: str('Локальный путь на диске для копирования в хранилище (для save)'),
          base64: str('Данные файла в Base64 (для save, если не задан source_os_path)'),
          from_path: str('Путь заметки, в которую вставляется вложение (учитывается при attachmentLocation=current|subfolder)'),
          max_bytes: num('Максимальный размер при read_base64 (по умолчанию 2 МБ)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'find_orphans') {
          const allFiles = await store.listFiles({ includeExcluded: true })
          const attachments = allFiles.filter((f) => f.kind === 'attachment')
          const docs = await Promise.all(
            allFiles
              .filter((f) => f.kind === 'note' || f.kind === 'base' || f.kind === 'canvas')
              .map(async (f) => ({ path: f.path, text: await store.readText(f.path) })),
          )
          const orphans = attachments
            .filter((att) => {
              const name = baseName(att.path).toLowerCase()
              return !docs.some((d) => d.text.toLowerCase().includes(name))
            })
            .map((a) => ({ path: a.path, size: a.size ?? 0 }))
          return jsonOut({ count: orphans.length, orphans })
        }
        if (action === 'save') {
          const sourceOsPath = optStr(args, 'source_os_path')
          const b64 = optStr(args, 'base64')
          if (!sourceOsPath && !b64) throw new ToolError('Укажите source_os_path или base64')
          const bytes = sourceOsPath ? new Uint8Array(await readFile(sourceOsPath)) : new Uint8Array(Buffer.from(b64!, 'base64'))
          const rawName = optStr(args, 'path') || (sourceOsPath ? basename(sourceOsPath) : 'attachment.bin')
          const s = await store.getVaultSettings()
          const targetRel = rawName.includes('/')
            ? validateNewPath(rawName)
            : await store.freePath(validateNewPath(`${attachmentFolderFor(s, optStr(args, 'from_path'))}${rawName.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/^\.+/, '')}`))
          await store.writeBytes(targetRel, bytes)
          return jsonOut({ ok: true, path: targetRel, size: bytes.length })
        }
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const bytes = await store.readBytes(path)
        if (action === 'read_info') {
          return jsonOut({ path, size: bytes.length })
        }
        const maxBytes = optNum(args, 'max_bytes') ?? 2 * 1024 * 1024
        if (bytes.length > maxBytes) throw new ToolError(`Файл (${bytes.length} байт) больше лимита read_base64 (${maxBytes} байт)`)
        return jsonOut({ path, size: bytes.length, base64: Buffer.from(bytes).toString('base64') })
      },
    },
  ]
}
