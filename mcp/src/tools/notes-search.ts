// Tools for daily/unique notes, templates, note composer, full search & replace, outline, heading relink, links, graph, tasks, slides, and HTML export.
import * as Y from 'yjs'
import { folderPrefix } from '../../../app/src/renderer/src/fileOps.ts'
import { extractReplacement, mergeInto } from '../../../app/src/renderer/src/composerLogic.ts'
import {
  buildGraph,
  displayName,
  findHeading,
  headings,
  linkMention,
  linkTargets,
  mentionLines,
  relinkHeading,
  renameHeadingLine,
  resolveLink,
} from '../../../app/src/renderer/src/links.ts'
import { applyTemplateProperties, frontmatterProps, noteAliases, readFrontmatter } from '../../../app/src/renderer/src/properties.ts'
import { parseQuery, sortResults, type SortMode } from '../../../app/src/renderer/src/search.ts'
import { planReplaceInText } from '../../../app/src/renderer/src/searchReplace.ts'
import { splitDeck } from '../../../app/src/renderer/src/slidesText.ts'
import { fillTemplate, formatDate, parseDateName } from '../../../app/src/renderer/src/templates.ts'
import { zonedNow } from '../../../server/src/notes.ts'
import { Site } from '../../../server/src/site.ts'
import { applyCanvasJson, canvasNodes, canvasToJson } from '../../../shared/canvas.ts'
import { ToolError, type ToolDefinition } from '../protocol.ts'
import type { BedrockStore } from '../vault-store.ts'
import { bool, enumProp, jsonOut, num, optBool, optNum, optStr, optStrArr, reqStr, resolveExistingPath, schema, str, strArr, validateNewPath } from './helpers.ts'

const TASK_LINE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)(\]\s*(.*))$/
const FOOTNOTE_DEF = /^\[\^([^\]]+)\]:\s*(.+)$/
const BLOCK_ID_LINE = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/

function parseLocalDate(raw?: string): Date {
  if (!raw) return new Date()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0))
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) throw new ToolError(`Некорректная дата: ${raw}`)
  return d
}

export function notesSearchTools(store: BedrockStore): ToolDefinition[] {
  return [
    {
      name: 'daily_note',
      description: 'Ежедневная заметка: получить/создать сегодняшнюю (или за указанную дату, с учётом часового пояса команды и шаблона), дописать, вставить в начало или шагнуть к предыдущей/следующей.',
      inputSchema: schema(
        {
          action: enumProp(['get_or_create', 'append', 'prepend', 'step'], 'Действие с ежедневной заметкой'),
          content: str('Текст для добавления (для append/prepend)'),
          date: str('Дата YYYY-MM-DD (по умолчанию сегодня по timezone хранилища)'),
          current_path: str('Путь текущей ежедневной заметки (для action=step)'),
          direction: enumProp(['prev', 'next'], 'Направление шага относительно current_path или date (для step)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const s = await store.getVaultSettings()
        const format = s.dailyFormat || 'YYYY-MM-DD'
        const folder = folderPrefix(s.dailyFolder)
        const files = await store.listFiles({ includeExcluded: true })
        const notes = files.filter((f) => f.kind === 'note')

        if (action === 'step') {
          const dir = optStr(args, 'direction') === 'prev' ? -1 : 1
          const dated = notes
            .filter((n) => !folder || n.path.startsWith(folder))
            .map((n) => ({ path: n.path, date: parseDateName(displayName(n.path), format) }))
            .filter((x): x is { path: string; date: Date } => x.date !== null)
            .sort((a, b) => a.date.getTime() - b.date.getTime())
          if (!dated.length) return jsonOut({ found: false, message: 'В хранилище нет ежедневных заметок' })
          const curPath = optStr(args, 'current_path')
          const curDate = curPath ? parseDateName(displayName(curPath), format) : parseLocalDate(optStr(args, 'date'))
          const curTime = curDate ? curDate.getTime() : Date.now()
          const hit = dir < 0 ? [...dated].reverse().find((x) => x.date.getTime() < curTime) : dated.find((x) => x.date.getTime() > curTime)
          if (!hit) return jsonOut({ found: false, message: 'Подходящей ежедневной заметки не найдено' })
          return jsonOut({ found: true, path: hit.path, content: await store.readText(hit.path) })
        }

        const rawDate = optStr(args, 'date')
        const targetDate = rawDate ? parseLocalDate(rawDate) : zonedNow(s.timezone || 'UTC')
        const name = formatDate(targetDate, format)
        const path = validateNewPath(`${folder}${name}.md`)
        const existed = await store.fileExists(path)
        let text = existed ? await store.readText(path) : ''
        if (!existed && s.dailyTemplate) {
          const tplPath = await store.resolvePath(s.dailyTemplate).catch(() => null)
          if (tplPath) text = fillTemplate(await store.readText(tplPath), displayName(path), s, targetDate)
        }
        const content = optStr(args, 'content') ?? ''
        if (action === 'append' && content) {
          text = text + (text && !text.endsWith('\n') ? '\n' : '') + content
          await store.writeText(path, text)
        } else if (action === 'prepend' && content) {
          const fmEnd = readFrontmatter(text)?.end ?? 0
          const head = text.slice(0, fmEnd)
          const body = text.slice(fmEnd).replace(/^\n+/, '')
          text = `${head}${content}${content.endsWith('\n') ? '' : '\n'}${body ? `\n${body}` : ''}`
          await store.writeText(path, text)
        } else if (!existed) {
          await store.writeText(path, text)
        }
        return jsonOut({ ok: true, path, created: !existed, content: text })
      },
    },
    {
      name: 'unique_note',
      description: 'Создаёт Zettelkasten/уникальную заметку с именем по текущему времени (uniqueFolder, uniqueFormat, uniqueTemplate).',
      inputSchema: schema({
        content: str('Дополнительное содержимое после шаблона'),
        title_suffix: str('Опциональный суффикс к имени файла после временной метки'),
      }),
      handler: async (args) => {
        const s = await store.getVaultSettings()
        const stamp = formatDate(zonedNow(s.timezone || 'UTC'), s.uniqueFormat || 'YYYYMMDDHHmm')
        const suffix = optStr(args, 'title_suffix')?.trim()
        const rawName = suffix ? `${stamp} ${suffix}.md` : `${stamp}.md`
        const desired = validateNewPath(`${folderPrefix(s.uniqueFolder)}${rawName}`)
        const path = await store.freePath(desired)
        let body = ''
        if (s.uniqueTemplate) {
          const tplPath = await store.resolvePath(s.uniqueTemplate).catch(() => null)
          if (tplPath) body = fillTemplate(await store.readText(tplPath), displayName(path), s)
        }
        const extra = optStr(args, 'content')
        if (extra) body = body ? `${body.trimEnd()}\n\n${extra}` : extra
        await store.writeText(path, body)
        return jsonOut({ ok: true, path, content: body })
      },
    },
    {
      name: 'manage_templates',
      description: 'Работа с шаблонами Bedrock (папка templateFolder): список шаблонов, рендер с переменными {{title}}, {{date}}, {{time}}, {{date:FORMAT}} или применение к заметке со слиянием YAML-свойств.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'render', 'apply_to_note'], 'Действие с шаблоном'),
          template: str('Путь или имя шаблона (для render, apply_to_note)'),
          title: str('Заголовок для {{title}} (для render; для apply_to_note берётся из имени заметки)'),
          note_path: str('Путь заметки (для apply_to_note)'),
          position: enumProp(['append', 'prepend'], 'Куда вставить тело шаблона в заметку (по умолчанию append)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const s = await store.getVaultSettings()
        const folder = folderPrefix(s.templateFolder || 'Templates')
        if (action === 'list') {
          const templates = (await store.listFiles({ kind: 'note' })).filter((f) => !folder || f.path.startsWith(folder))
          return jsonOut({ templateFolder: folder, templates: templates.map((t) => t.path) })
        }
        const tplRef = reqStr(args, 'template')
        const tplPath = await resolveExistingPath(store, tplRef.endsWith('.md') ? tplRef : `${folder}${tplRef}.md`).catch(() =>
          resolveExistingPath(store, tplRef),
        )
        const tplRaw = await store.readText(tplPath)
        if (action === 'render') {
          const title = optStr(args, 'title') ?? 'Untitled'
          return jsonOut({ template: tplPath, rendered: fillTemplate(tplRaw, title, s) })
        }
        const notePath = await resolveExistingPath(store, reqStr(args, 'note_path'))
        const filled = fillTemplate(tplRaw, displayName(notePath), s)
        const current = await store.readText(notePath)
        const { noteText, body } = applyTemplateProperties(current, filled)
        const pos = optStr(args, 'position') ?? 'append'
        const bodyClean = body.trim()
        let next = noteText
        if (bodyClean) {
          if (pos === 'prepend') {
            const fmEnd = readFrontmatter(noteText)?.end ?? 0
            const head = noteText.slice(0, fmEnd)
            const rest = noteText.slice(fmEnd).replace(/^\n+/, '')
            next = `${head}${bodyClean}\n${rest ? `\n${rest}` : ''}`
          } else {
            next = noteText.trim() ? `${noteText.trimEnd()}\n\n${bodyClean}\n` : `${noteText}${bodyClean}\n`
          }
        }
        await store.writeText(notePath, next)
        return jsonOut({ ok: true, notePath, template: tplPath, content: next })
      },
    },
    {
      name: 'note_composer',
      description: 'Объединение заметок (merge: слияние текста, frontmatter-свойств, обновление ссылок и удаление источников в корзину) и вынос фрагмента в новую заметку (extract: с заменой на [[ссылку]], ![[встраивание]] или удаление).',
      inputSchema: schema(
        {
          action: enumProp(['merge', 'extract'], 'Операция Note Composer'),
          source_paths: strArr('Массив путей исходных заметок (для merge)'),
          target_path: str('Путь целевой заметки (для merge или новая заметка для extract)'),
          where: enumProp(['append', 'prepend'], 'В конец или начало целевой заметки (для merge, по умолчанию append)'),
          template: str('Шаблон объединения с {{content}}, {{fromTitle}}, {{newTitle}} (опционально)'),
          dry_run: bool('Только показать план без изменения файлов'),
          source_path: str('Путь исходной заметки (для extract)'),
          start_line: num('Начальная строка 1-based для выноса (для extract)'),
          end_line: num('Конечная строка 1-based для выноса (для extract)'),
          section: str('Альтернатива строкам: заголовок "#Раздел" для выноса (для extract)'),
          replace_mode: enumProp(['link', 'embed', 'none'], 'Что оставить на месте вынесенного текста (по умолчанию link)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const dryRun = optBool(args, 'dry_run') ?? false
        let defaultTemplate = optStr(args, 'template') ?? ''
        let defaultExtract: 'link' | 'embed' | 'none' = 'link'
        const meta = await store.getMetaDoc()
        if (meta) {
          try {
            const c = meta.doc.getMap<string>('composer')
            if (!defaultTemplate) defaultTemplate = c.get('template') ?? ''
            const ex = c.get('extract')
            if (ex === 'embed' || ex === 'none' || ex === 'link') defaultExtract = ex
          } finally {
            meta.cleanup?.()
          }
        }

        if (action === 'merge') {
          const rawSources = optStrArr(args, 'source_paths')
          if (!rawSources?.length) throw new ToolError('Укажите source_paths для action=merge')
          const targetPath = await resolveExistingPath(store, reqStr(args, 'target_path'))
          const sources = (await Promise.all(rawSources.map((s) => resolveExistingPath(store, s)))).filter((p) => p !== targetPath)
          if (!sources.length) throw new ToolError('Нет исходных заметок, отличных от целевой')
          const where = (optStr(args, 'where') as 'append' | 'prepend' | undefined) ?? 'append'

          let mergedText = await store.readText(targetPath)
          for (const src of where === 'prepend' ? [...sources].reverse() : sources) {
            mergedText = mergeInto(mergedText, await store.readText(src), where, defaultTemplate, {
              fromTitle: displayName(src),
              newTitle: displayName(targetPath),
            })
          }
          if (dryRun) return jsonOut({ dryRun: true, targetPath, mergedSources: sources, resultingContent: mergedText })

          await store.writeText(targetPath, mergedText)
          const relinked: string[] = []
          for (const src of sources) {
            const res = await store.relinkReferences(src, targetPath)
            res.files.forEach((f) => !relinked.includes(f) && relinked.push(f))
            await store.deleteFile(src)
          }
          return jsonOut({ ok: true, targetPath, mergedSources: sources, relinkedFiles: relinked })
        }

        // extract
        const sourcePath = await resolveExistingPath(store, reqStr(args, 'source_path'))
        const rawTarget = validateNewPath(reqStr(args, 'target_path').endsWith('.md') ? reqStr(args, 'target_path') : `${reqStr(args, 'target_path')}.md`)
        const targetPath = await store.freePath(rawTarget)
        const mode = (optStr(args, 'replace_mode') as 'link' | 'embed' | 'none' | undefined) ?? defaultExtract
        const sourceText = await store.readText(sourcePath)
        const lines = sourceText.split('\n')

        let fromLine = optNum(args, 'start_line')
        let toLine = optNum(args, 'end_line')
        const sec = optStr(args, 'section')
        if (sec) {
          const found = findHeading(headings(sourceText), lines.length, sec)
          if (!found) throw new ToolError(`Заголовок «${sec}» не найден в ${sourcePath}`)
          fromLine = found.heading.line + 1
          toLine = found.end
        }
        if (!fromLine || !toLine || fromLine < 1 || toLine < fromLine || toLine > lines.length) {
          throw new ToolError(`Укажите корректный диапазон start_line/end_line или section (всего строк: ${lines.length})`)
        }
        const extracted = lines.slice(fromLine - 1, toLine).join('\n').trim()
        const newContent = defaultTemplate
          ? defaultTemplate
              .replace(/\{\{\s*content\s*\}\}/g, extracted)
              .replace(/\{\{\s*fromTitle\s*\}\}/g, displayName(sourcePath))
              .replace(/\{\{\s*newTitle\s*\}\}/g, displayName(targetPath))
          : extracted
        const allFiles = await store.listFiles({ includeExcluded: true })
        const name = displayName(targetPath)
        const taken = allFiles.some((f) => f.path !== targetPath && displayName(f.path).toLowerCase() === name.toLowerCase())
        const linkName = taken ? targetPath.replace(/\.md$/i, '') : name
        const replacement = extractReplacement(mode, linkName)
        const nextLines = [...lines]
        nextLines.splice(fromLine - 1, toLine - fromLine + 1, ...(replacement ? [replacement] : []))
        const nextSource = nextLines.join('\n')
        if (dryRun) return jsonOut({ dryRun: true, sourcePath, targetPath, replacement, newNoteContent: newContent })

        await store.writeText(targetPath, newContent + '\n')
        await store.writeText(sourcePath, nextSource)
        return jsonOut({ ok: true, sourcePath, targetPath, replacement })
      },
    },
    {
      name: 'search',
      description: 'Полнотекстовый поиск по хранилищу (.md и .canvas) с полным синтаксисом Obsidian: слова, "фразы", -исключение, OR, (...), /regex/, file:, path:, content:, tag:, line:, block:, section:, task:, task-todo:, task-done:, match-case:, ignore-case:, [свойство], [свойство:значение], [свойство:<5].',
      inputSchema: schema(
        {
          query: str('Поисковый запрос (синтаксис Obsidian/Bedrock)'),
          sort: enumProp(['relevance', 'name', 'name-desc', 'mtime', 'mtime-asc', 'ctime', 'ctime-asc'], 'Сортировка результатов'),
          match_case: bool('Учитывать регистр по умолчанию'),
          include_canvases: bool('Искать также внутри карточек .canvas (по умолчанию true)'),
          limit: num('Максимум результатов (по умолчанию 50)'),
        },
        ['query'],
      ),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const rawQuery = reqStr(args, 'query')
        const matchCase = optBool(args, 'match_case') ?? false
        const parsed = parseQuery(rawQuery, matchCase)
        if (!parsed) return jsonOut({ query: rawQuery, explain: [], total: 0, hits: [] })
        const notes = await store.allNotesWithText()
        const canvases = (optBool(args, 'include_canvases') ?? true) ? await store.allCanvasesWithMeta() : []
        const corpus = [...notes, ...canvases]
        const stats = await store.getStats()
        const matched = corpus
          .filter((n) => parsed.test(n))
          .map((n) => ({
            path: n.path,
            score: parsed.score(n),
            lines: n.text
              .split('\n')
              .map((text, idx) => ({ line: idx + 1, text }))
              .filter((l) => parsed.hit(l.text))
              .slice(0, 5)
              .map((l) => ({ line: l.line, text: l.text.trim().slice(0, 220) })),
          }))
        const sortMode = (optStr(args, 'sort') as SortMode | undefined) ?? 'relevance'
        const sorted = sortResults(matched, sortMode, stats)
        const limit = optNum(args, 'limit') ?? 50
        return jsonOut({
          query: rawQuery,
          explain: parsed.explain,
          total: sorted.length,
          hits: sorted.slice(0, Math.max(1, limit)),
        })
      },
    },
    {
      name: 'search_and_replace',
      description: 'Глобальный поиск и замена по заметкам хранилища (обычный текст и /regex/ с $1, $&). По умолчанию dry_run=true для безопасного предпросмотра.',
      inputSchema: schema(
        {
          query: str('Поисковый запрос (обычный текст, "фраза", /regex/, и/или фильтры path:/tag:/[prop])'),
          replacement: str('Текст замены (поддерживает $1, $& для regex)'),
          paths: strArr('Опционально: ограничить замену только указанными путями заметок'),
          match_case: bool('Учитывать регистр по умолчанию'),
          dry_run: bool('Только предпросмотр изменений без записи (по умолчанию true)'),
        },
        ['query', 'replacement'],
      ),
      handler: async (args) => {
        const rawQuery = reqStr(args, 'query')
        const replacement = optStr(args, 'replacement') ?? ''
        const dryRun = optBool(args, 'dry_run') ?? true
        const parsed = parseQuery(rawQuery, optBool(args, 'match_case') ?? false)
        if (!parsed || !parsed.replacePatterns.length) {
          throw new ToolError('В запросе нет положительного текстового или regex-шаблона для замены.')
        }
        const onlyPaths = optStrArr(args, 'paths')
        const notes = await store.allNotesWithText()
        const targetNotes = onlyPaths ? notes.filter((n) => onlyPaths.includes(n.path)) : notes.filter((n) => parsed.test(n))

        const results: { path: string; matchCount: number; matches: { line: number; before: string; after: string }[] }[] = []
        for (const n of targetNotes) {
          const plan = planReplaceInText(n.text, parsed.replacePatterns, replacement)
          if (!plan.matches.length || plan.nextText === n.text) continue
          if (!dryRun) await store.writeText(n.path, plan.nextText)
          results.push({
            path: n.path,
            matchCount: plan.matches.length,
            matches: plan.matches.slice(0, 20).map((m) => ({ line: m.line + 1, before: m.before, after: m.after })),
          })
        }
        return jsonOut({
          dryRun,
          filesAffected: results.length,
          totalReplacements: results.reduce((s, r) => s + r.matchCount, 0),
          files: results,
        })
      },
    },
    {
      name: 'get_outline',
      description: 'Возвращает структуру заметки: все заголовки (уровень, текст, 1-based строка), идентификаторы блоков ^block-id и определения сносок [^id].',
      inputSchema: schema({ path: str('Путь к заметке') }, ['path']),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const text = await store.readText(path)
        const hList = headings(text).map((h) => ({ level: h.level, text: h.text, line: h.line + 1 }))
        const blocks: { id: string; line: number; text: string }[] = []
        const footnotes: { id: string; line: number; text: string }[] = []
        text.split('\n').forEach((line, idx) => {
          const b = BLOCK_ID_LINE.exec(line)
          if (b) blocks.push({ id: b[1], line: idx + 1, text: line.trim() })
          const fn = FOOTNOTE_DEF.exec(line)
          if (fn) footnotes.push({ id: fn[1], line: idx + 1, text: fn[2].trim() })
        })
        return jsonOut({ path, headings: hList, blocks, footnotes })
      },
    },
    {
      name: 'rename_heading',
      description: 'Переименовывает заголовок в заметке и автоматически обновляет все ссылки [[Note#Old]], [[Note#Parent#Old]], ![[Note#Old]], [[#Old]], [x](Note.md#Old) и subpath в .canvas по всему хранилищу.',
      inputSchema: schema(
        {
          path: str('Путь заметки'),
          new_title: str('Новое название заголовка'),
          line: num('1-based номер строки заголовка (обязательно, если не указан old_heading)'),
          old_heading: str('Альтернатива line: текущий текст заголовка для поиска'),
        },
        ['path', 'new_title'],
      ),
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const nextTitle = reqStr(args, 'new_title')
        const text = await store.readText(path)
        const hList = headings(text)
        let line0 = optNum(args, 'line') !== undefined ? optNum(args, 'line')! - 1 : -1
        const oldHeading = optStr(args, 'old_heading')
        if (line0 < 0 && oldHeading) {
          const q = oldHeading.replace(/^#+\s*/, '').trim().toLowerCase()
          const hit = hList.find((h) => h.text.toLowerCase() === q)
          if (!hit) throw new ToolError(`Заголовок «${oldHeading}» не найден в ${path}`)
          line0 = hit.line
        }
        if (line0 < 0) throw new ToolError('Укажите line (1-based) или old_heading')
        const renamed = renameHeadingLine(text, line0, nextTitle)
        if (!renamed) throw new ToolError(`Не удалось переименовать заголовок на строке ${line0 + 1}`)

        const files = await store.listFiles({ includeExcluded: true })
        const fileRefs = files.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
        const targetId = fileRefs.find((f) => f.path === path)!.id
        let updatedFiles = 0
        let updatedLinks = 0
        const touched: string[] = []

        for (const f of files) {
          if (f.kind === 'note') {
            const isSameNote = f.path === path
            const base = isSameNote ? renamed.text : await store.readText(f.path)
            const pointsHere = (t: string) => resolveLink(t, fileRefs, f.path)?.id === targetId
            const res = relinkHeading(base, {
              isSameNote,
              pointsHere,
              oldTitle: renamed.oldTitle,
              newTitle: renamed.newTitle,
              ancestorPath: renamed.ancestorPath,
              isFirstMatch: renamed.isFirstMatch,
            })
            if (isSameNote || res.text !== base) {
              await store.writeText(f.path, res.text)
              if (res.count > 0) {
                updatedFiles++
                updatedLinks += res.count
                touched.push(f.path)
              }
            }
          } else if (f.kind === 'canvas') {
            const raw = await store.readText(f.path)
            const doc = new Y.Doc()
            applyCanvasJson(doc, raw)
            const nodes = canvasNodes(doc)
            let canvasHits = 0
            doc.transact(() => {
              for (const n of nodes.values()) {
                if (n.type !== 'file' || n.file !== path || !n.subpath?.startsWith('#')) continue
                const res = relinkHeading(`[[${n.subpath}]]`, {
                  isSameNote: true,
                  pointsHere: () => false,
                  oldTitle: renamed.oldTitle,
                  newTitle: renamed.newTitle,
                  ancestorPath: renamed.ancestorPath,
                  isFirstMatch: renamed.isFirstMatch,
                })
                if (res.count > 0) {
                  nodes.set(n.id, { ...n, subpath: res.text.slice(2, -2) })
                  canvasHits += res.count
                }
              }
            })
            if (canvasHits > 0) {
              await store.writeText(f.path, canvasToJson(doc))
              updatedFiles++
              updatedLinks += canvasHits
              touched.push(f.path)
            }
            doc.destroy()
          }
        }
        return jsonOut({
          ok: true,
          path,
          oldTitle: renamed.oldTitle,
          newTitle: renamed.newTitle,
          updatedFiles,
          updatedLinks,
          touched,
        })
      },
    },
    {
      name: 'analyze_links',
      description: 'Анализ связей: обратные ссылки (backlinks), исходящие ссылки (outgoing), аудит битых/несуществующих ссылок (broken), неупомянутые в виде ссылок упоминания (unlinked_mentions) и превращение упоминания в [[ссылку]] (link_mention).',
      inputSchema: schema(
        {
          action: enumProp(['backlinks', 'outgoing', 'broken', 'unlinked_mentions', 'link_mention'], 'Режим анализа ссылок'),
          path: str('Путь заметки/файла (для backlinks, outgoing, unlinked_mentions, опционально для broken)'),
          mention_file: str('Путь файла, в котором нужно превратить упоминание в ссылку (для link_mention)'),
          line: num('1-based номер строки (для link_mention)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const allFiles = await store.listFiles({ includeExcluded: true })
        const fileRefs = allFiles.map((f, i) => ({ id: f.id ?? String(i), path: f.path }))
        const notes = await store.allNotesWithText()

        if (action === 'backlinks') {
          const path = await resolveExistingPath(store, reqStr(args, 'path'))
          const targetId = fileRefs.find((f) => f.path === path)!.id
          const refs: { path: string; kind: string; lines?: number[] }[] = []
          for (const n of notes) {
            if (n.path === path) continue
            const hitLines: number[] = []
            n.text.split('\n').forEach((l, i) => {
              if (linkTargets(l).some((t) => resolveLink(t, fileRefs, n.path)?.id === targetId)) hitLines.push(i + 1)
            })
            if (hitLines.length) refs.push({ path: n.path, kind: 'note', lines: hitLines })
          }
          for (const c of allFiles.filter((f) => f.kind === 'canvas')) {
            const raw = await store.readText(c.path)
            const doc = new Y.Doc()
            applyCanvasJson(doc, raw)
            const has = [...canvasNodes(doc).values()].some((nd) => nd.type === 'file' && nd.file === path)
            doc.destroy()
            if (has) refs.push({ path: c.path, kind: 'canvas' })
          }
          return jsonOut({ path, count: refs.length, backlinks: refs })
        }

        if (action === 'outgoing') {
          const path = await resolveExistingPath(store, reqStr(args, 'path'))
          const text = await store.readText(path)
          const targets = [...new Set(linkTargets(text))].map((t) => ({
            target: t,
            resolved: resolveLink(t, fileRefs, path)?.path ?? null,
          }))
          return jsonOut({ path, count: targets.length, outgoing: targets })
        }

        if (action === 'broken') {
          const filterPath = optStr(args, 'path') ? await resolveExistingPath(store, optStr(args, 'path')!) : null
          const targetNotes = filterPath ? notes.filter((n) => n.path === filterPath) : notes
          const broken: { path: string; brokenTargets: string[] }[] = []
          for (const n of targetNotes) {
            const missing = [...new Set(linkTargets(n.text))].filter((t) => !resolveLink(t, fileRefs, n.path))
            if (missing.length) broken.push({ path: n.path, brokenTargets: missing })
          }
          return jsonOut({ notesWithBrokenLinks: broken.length, broken })
        }

        const targetPath = await resolveExistingPath(store, reqStr(args, 'path'))
        const targetText = await store.readText(targetPath)
        const name = displayName(targetPath)
        const aliases = noteAliases(targetText)

        if (action === 'unlinked_mentions') {
          const names = [name, ...aliases]
          const hits: { path: string; mentions: { line: number; text: string }[] }[] = []
          for (const n of notes) {
            if (n.path === targetPath) continue
            const lines = n.text.split('\n')
            const lineNums = mentionLines(n.text, names)
            if (lineNums.length) {
              hits.push({
                path: n.path,
                mentions: lineNums.map((ln) => ({ line: ln + 1, text: lines[ln].trim() })),
              })
            }
          }
          return jsonOut({ target: targetPath, aliases, count: hits.length, files: hits })
        }

        // link_mention
        const mentionFile = await resolveExistingPath(store, reqStr(args, 'mention_file'))
        const line = optNum(args, 'line')
        if (!line || line < 1) throw new ToolError('Укажите line (1-based) для link_mention')
        const raw = await store.readText(mentionFile)
        const lines = raw.split('\n')
        if (line > lines.length) throw new ToolError(`Строка ${line} вне диапазона (всего ${lines.length})`)
        const s = await store.getVaultSettings()
        const targetRef = linkTargets(`[[${name}]]`)[0]
        const beforeLine = lines[line - 1]
        const afterLine = linkMention(beforeLine, name, aliases, (found) => {
          if (s.useWikilinks) {
            const isSame = found.toLowerCase() === targetRef.toLowerCase()
            return isSame ? `[[${name}]]` : `[[${name}|${found}]]`
          }
          return `[${found}](${encodeURI(targetPath)})`
        })
        if (afterLine === beforeLine) throw new ToolError(`Упоминание «${name}» не найдено на строке ${line}`)
        lines[line - 1] = afterLine
        await store.writeText(mentionFile, lines.join('\n'))
        return jsonOut({ ok: true, file: mentionFile, line, before: beforeLine, after: afterLine })
      },
    },
    {
      name: 'get_graph',
      description: 'Строит граф связей хранилища (глобальный или локальный вокруг заметки с глубиной depth), с фильтрами по тегу, поиску, сиротам и неразрешённым ссылкам.',
      inputSchema: schema({
        path: str('Если указан — строится локальный граф вокруг этой заметки'),
        depth: num('Глубина локального графа (по умолчанию 1)'),
        include_orphans: bool('Включать изолированные заметки без связей (по умолчанию true)'),
        include_tags: bool('Включать теги как узлы графа (по умолчанию false)'),
        existing_only: bool('Только существующие заметки, без нереализованных [[ссылок]] (по умолчанию false)'),
        search: str('Фильтр заметок по подстроке пути'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const notes = await store.allNotesWithText()
        const pathArg = optStr(args, 'path')
        const localPath = pathArg ? await resolveExistingPath(store, pathArg) : undefined
        const localId = localPath ? notes.find((n) => n.path === localPath)?.id : undefined
        const graph = buildGraph(
          notes,
          {
            search: optStr(args, 'search') ?? '',
            tags: optBool(args, 'include_tags') ?? false,
            existingOnly: optBool(args, 'existing_only') ?? false,
            orphans: optBool(args, 'include_orphans') ?? true,
          },
          localId ? { id: localId, depth: Math.max(1, optNum(args, 'depth') ?? 1) } : undefined,
        )
        return jsonOut({
          nodeCount: graph.nodes.length,
          linkCount: graph.links.length,
          nodes: graph.nodes,
          links: graph.links,
        })
      },
    },
    {
      name: 'manage_tasks',
      description: 'Поиск задач ([ ], [/], [x], [-], [?], [!], [>]) по заметке или всему хранилищу и переключение / установка статуса задачи.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'toggle', 'set_status'], 'Действие с задачами'),
          path: str('Путь заметки (обязателен для toggle/set_status; опционально для фильтра в list)'),
          folder: str('Фильтр по папке (для list)'),
          status: str('Фильтр статуса для list (например " ", "/", "x", "-") или новый маркер для set_status'),
          line: num('1-based номер строки задачи (для toggle и set_status)'),
          limit: num('Максимум задач (по умолчанию 200)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'list') {
          const pathArg = optStr(args, 'path')
          const exactPath = pathArg ? await resolveExistingPath(store, pathArg) : null
          const folder = optStr(args, 'folder') ? folderPrefix(optStr(args, 'folder')!) : ''
          const statusFilter = optStr(args, 'status')
          const limit = optNum(args, 'limit') ?? 200
          const notes = (await store.allNotesWithText()).filter((n) => (!exactPath || n.path === exactPath) && (!folder || n.path.startsWith(folder)))
          const tasks: { path: string; line: number; status: string; text: string }[] = []
          for (const n of notes) {
            const lines = n.text.split('\n')
            for (let i = 0; i < lines.length; i++) {
              const m = TASK_LINE.exec(lines[i])
              if (!m) continue
              if (statusFilter !== undefined && m[2] !== statusFilter) continue
              tasks.push({ path: n.path, line: i + 1, status: m[2], text: m[4].trim() })
              if (tasks.length >= limit) break
            }
            if (tasks.length >= limit) break
          }
          return jsonOut({ count: tasks.length, tasks })
        }

        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const line = optNum(args, 'line')
        if (!line || line < 1) throw new ToolError('Укажите line (1-based)')
        const text = await store.readText(path)
        const lines = text.split('\n')
        if (line > lines.length) throw new ToolError(`Строка ${line} вне диапазона`)
        const m = TASK_LINE.exec(lines[line - 1])
        if (!m) throw new ToolError(`Строка ${line} в ${path} не является задачей чеклиста`)
        const nextStatus = action === 'toggle' ? (m[2] === ' ' ? 'x' : ' ') : reqStr(args, 'status').slice(0, 1)
        lines[line - 1] = `${m[1]}${nextStatus}${m[3]}`
        await store.writeText(path, lines.join('\n'))
        return jsonOut({ ok: true, path, line, previousStatus: m[2], status: nextStatus, text: m[4].trim() })
      },
    },
    {
      name: 'get_word_count',
      description: 'Подсчитывает слова, символы, строки, задачи и примерное время чтения для одной заметки или всего хранилища.',
      inputSchema: schema({ path: str('Опционально: путь к конкретной заметке (без него — статистика по всему хранилищу)') }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const countOne = (text: string) => {
          const words = text.trim() ? text.trim().split(/\s+/).length : 0
          const chars = text.length
          const charsNoSpaces = text.replace(/\s+/g, '').length
          const lines = text.split('\n').length
          const tasks = text.split('\n').filter((l) => TASK_LINE.test(l)).length
          return { words, chars, charsNoSpaces, lines, tasks, readingMinutes: Math.max(1, Math.ceil(words / 200)) }
        }
        const pathArg = optStr(args, 'path')
        if (pathArg) {
          const path = await resolveExistingPath(store, pathArg)
          return jsonOut({ path, ...countOne(await store.readText(path)) })
        }
        const notes = await store.allNotesWithText()
        let words = 0, chars = 0, charsNoSpaces = 0, lines = 0, tasks = 0
        for (const n of notes) {
          const c = countOne(n.text)
          words += c.words
          chars += c.chars
          charsNoSpaces += c.charsNoSpaces
          lines += c.lines
          tasks += c.tasks
        }
        return jsonOut({ noteCount: notes.length, words, chars, charsNoSpaces, lines, tasks })
      },
    },
    {
      name: 'parse_slides',
      description: 'Разбирает заметку в презентацию (горизонтальные слайды ---, вертикальные --, заметки докладчика note:, фрагменты +).',
      inputSchema: schema({ path: str('Путь к заметке') }, ['path']),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const text = await store.readText(path)
        const body = text.slice(readFrontmatter(text)?.end ?? 0)
        const slides = splitDeck(body)
        return jsonOut({ path, slideCount: slides.length, slides })
      },
    },
    {
      name: 'export_note_html',
      description: 'Рендерит заметку в готовый standalone HTML через движок публикации Bedrock (включая callout, формулы таблиц, calc, keymap, dialogue, встроенные базы и холсты).',
      inputSchema: schema(
        {
          path: str('Путь к заметке (.md)'),
          theme: enumProp(['light', 'dark', 'auto'], 'Тема HTML-страницы'),
          save_to_vault_html: str('Опционально: НЕ использовать; вернёт готовый HTML строкой в ответе'),
        },
        ['path'],
      ),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const files = await store.listFiles({ includeExcluded: true })
        const notes = await Promise.all(
          files.filter((f) => f.kind === 'note').map(async (f) => ({ path: f.path, text: await store.readText(f.path), updated: f.mtime })),
        )
        const bases = await Promise.all(
          files.filter((f) => f.kind === 'base').map(async (f) => ({ path: f.path, text: await store.readText(f.path), updated: f.mtime })),
        )
        const canvases = await Promise.all(
          files.filter((f) => f.kind === 'canvas').map(async (f) => ({ path: f.path, text: await store.readText(f.path), updated: f.mtime })),
        )
        const attachments = new Map<string, string>()
        for (const f of files.filter((x) => x.kind === 'attachment')) attachments.set(f.path, f.path)
        if (await store.fileExists('publish.css')) attachments.set('publish.css', await store.readText('publish.css'))

        const raw = notes.find((n) => n.path === path)?.text ?? (await store.readText(path))
        const props = frontmatterProps(raw)
        const slug = typeof props.permalink === 'string' && props.permalink.trim() ? props.permalink.replace(/^\/+|\/+$/g, '') : path.replace(/\.md$/i, '')
        const theme = (optStr(args, 'theme') as 'light' | 'dark' | 'auto' | undefined) ?? 'light'
        const site = new Site({
          base: '/site/export',
          settings: { enabled: true, includeFolders: ['/'], theme },
          notes: notes.map((n) => (n.path === path ? { ...n, text: raw.startsWith('---') ? n.text.replace(/^---\r?\n/, '---\npublish: true\n') : `---\npublish: true\n---\n${n.text}` } : n)),
          bases,
          canvases,
          attachments,
        })
        const html = site.page(slug)
        if (!html) throw new ToolError(`Не удалось отрендерить HTML для ${path}`)
        return jsonOut({ path, slug, html })
      },
    },
  ]
}
