// Tools for game design (calc, table formulas, keymap, dialogue, Unity/GitHub) and collaboration/app config
// (comments, mentions, peers, history, bookmarks, settings, CSS snippets, plugins, and public site publish).
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import * as Y from 'yjs'
import { readUnityLocalFile, writeUnityExport } from '../../../app/src/main/unityExport.ts'
import { locateBlockEdit } from '../../../app/src/renderer/src/bases/blockEdit.ts'
import { folderPrefix } from '../../../app/src/renderer/src/fileOps.ts'
import { bookmarkKey, bookmarkTree, groupMembers, isInGroup, type Bookmark } from '../../../app/src/renderer/src/bookmarkModel.ts'
import { addThread, anchor, removeReply, removeThread, reply, setResolved, threads } from '../../../app/src/renderer/src/comments.ts'
import { CORE_PLUGINS, type CorePluginId } from '../../../app/src/renderer/src/corePlugins.ts'
import { hunks, lineDiff } from '../../../app/src/renderer/src/linediff.ts'
import { mentionItems, peopleOf, type Person } from '../../../app/src/renderer/src/mentions.ts'
import { bookmarksToObsidian, OBSIDIAN_FILES, toObsidian, type ObsidianFile } from '../../../app/src/renderer/src/obsidianConfig.ts'
import { parseHeader, pluginId, type PluginManifest } from '../../../app/src/renderer/src/pluginModel.ts'
import { frontmatterProps, setProperty } from '../../../app/src/renderer/src/properties.ts'
import { calcBlocks, computeCalc, findCalcBlock, patchSliderLine, toCsv } from '../../../shared/calc.ts'
import { parseDialogue, toDialogueJson } from '../../../shared/dialogue.ts'
import { computeDrift, extractUnityRefs, isValidBranch, isValidRepo, resolveUnityPath, type GhCommitInfo, type GhTreeResponse } from '../../../shared/github.ts'
import { parseKeymap, toKeymapJson } from '../../../shared/keymap.ts'
import { hashSitePassword } from '../../../shared/sitePassword.ts'
import { evalTable } from '../../../shared/tableFormulas.ts'
import { toCSharpWrapper, toUnityJson } from '../../../shared/unityExport.ts'
import { ToolError, type ToolDefinition } from '../protocol.ts'
import type { BedrockStore, VaultSettings } from '../vault-store.ts'
import { bool, enumProp, jsonOut, makeNoteResolver, num, optBool, optNum, optStr, reqStr, resolveExistingPath, schema, str } from './helpers.ts'

async function resolveCalcSource(store: BedrockStore, args: Record<string, unknown>): Promise<{ source: string; path?: string; noteText?: string }> {
  const rawSource = optStr(args, 'source')
  if (rawSource !== undefined) return { source: rawSource }
  const path = await resolveExistingPath(store, reqStr(args, 'path'))
  const noteText = await store.readText(path)
  const blockName = optStr(args, 'block_name')
  if (blockName) {
    const blk = findCalcBlock(noteText, blockName)
    if (blk === null) throw new ToolError(`Блок calc «${blockName}» не найден в ${path}`)
    return { source: blk, path, noteText }
  }
  const blocks = calcBlocks(noteText)
  const idx = optNum(args, 'block_index') ?? 0
  if (blocks[idx] === undefined) throw new ToolError(`Блок calc #${idx} не найден в ${path} (всего: ${blocks.length})`)
  return { source: blocks[idx], path, noteText }
}

function parseMarkdownTables(md: string): string[][][] {
  const tables: string[][][] = []
  const lines = md.split('\n')
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim())
  const isSep = (line: string) => /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line)
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].includes('|') || !isSep(lines[i + 1])) continue
    const grid: string[][] = [splitRow(lines[i])]
    let j = i + 2
    while (j < lines.length && lines[j].includes('|') && lines[j].trim() !== '') {
      grid.push(splitRow(lines[j]))
      j++
    }
    tables.push(grid)
    i = j - 1
  }
  return tables
}

function extractFenced(md: string, lang: string): string[] {
  const re = new RegExp(`(?:^|\\n)(?:\`{3,}|~{3,})[ \\t]*${lang}[ \\t]*\\n([\\s\\S]*?)\\n(?:\`{3,}|~{3,})[ \\t]*(?=\\n|$)`, 'gi')
  return [...md.matchAll(re)].map((m) => m[1])
}

async function listUnityDirFiles(root: string, dir = root, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const skip = new Set(['Library', 'Temp', 'Logs', 'obj', 'Build', 'Builds', 'UserSettings', 'MemoryCaptures', '.git', '.vs', '.idea', 'node_modules'])
  for (const e of entries) {
    if (dir === root && skip.has(e.name)) continue
    const abs = join(dir, e.name)
    if (e.isDirectory()) await listUnityDirFiles(root, abs, out)
    else if (e.isFile() && !/\.meta$/i.test(e.name)) out.push(relative(root, abs).split(sep).join('/'))
  }
  return out
}

export function gamedevCollabTools(store: BedrockStore): ToolDefinition[] {
  return [
    {
      name: 'eval_calc',
      description: 'Вычисляет ```calc блок баланса (из заметки или сырого source), автоматически разрешая ссылки use: alias = [[Заметка#Блок]] по хранилищу; возвращает колонки, строки, суммы, константы, слайдеры и CSV.',
      inputSchema: schema({
        path: str('Путь к заметке с блоком ```calc'),
        source: str('Альтернатива path: сырой код calc-блока'),
        block_name: str('Имя calc-блока (строка `name: ...`), если в заметке их несколько'),
        block_index: num('0-based индекс calc-блока в заметке (по умолчанию 0)'),
        overrides: { description: 'Объект { имяКонстанты: число } для what-if проверки слайдеров' },
        include_csv: bool('Включить CSV-представление в ответ'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const { source, path } = await resolveCalcSource(store, args)
        const notes = await store.allNotesWithText()
        const resolve = makeNoteResolver(notes)
        const overrides = args.overrides && typeof args.overrides === 'object' && !Array.isArray(args.overrides) ? (args.overrides as Record<string, number>) : undefined
        const res = computeCalc(source, { overrides, resolve })
        return jsonOut({
          ...(path ? { path } : {}),
          ...res,
          ...(optBool(args, 'include_csv') ? { csv: toCsv(res) } : {}),
        })
      },
    },
    {
      name: 'set_calc_slider',
      description: 'Изменяет значение слайдера (what-if параметра) внутри ```calc блока в заметке так же, как перетаскивание слайдера в редакторе Bedrock.',
      inputSchema: schema(
        {
          path: str('Путь к заметке'),
          slider_name: str('Имя константы-слайдера'),
          value: num('Новое числовое значение'),
          block_name: str('Имя блока calc (если их несколько)'),
          block_index: num('0-based индекс calc-блока (по умолчанию 0)'),
        },
        ['path', 'slider_name', 'value'],
      ),
      handler: async (args) => {
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const sliderName = reqStr(args, 'slider_name')
        const value = optNum(args, 'value')
        if (value === undefined) throw new ToolError('Укажите числовое value')
        const text = await store.readText(path)
        const blockName = optStr(args, 'block_name')
        const idx = optNum(args, 'block_index') ?? 0
        const block = blockName ? findCalcBlock(text, blockName) : calcBlocks(text)[idx]
        if (!block) throw new ToolError(`Блок calc не найден в ${path}`)
        const res = computeCalc(block)
        const slider = res.sliders.find((s) => s.name === sliderName)
        if (!slider) throw new ToolError(`Слайдер «${sliderName}» не найден. Доступны: ${res.sliders.map((s) => s.name).join(', ') || 'нет'}`)
        const clamped = Math.min(slider.max, Math.max(slider.min, value))
        const patched = patchSliderLine(slider.line, clamped)
        const loc = locateBlockEdit(text, { source: block, from: slider.line, to: patched })
        if (!loc) throw new ToolError(`Не удалось однозначно локализовать строку слайдера «${slider.line}»`)
        const next = text.slice(0, loc.from) + loc.insert + text.slice(loc.to)
        await store.writeText(path, next)
        return jsonOut({ ok: true, path, slider: sliderName, value: clamped, updatedLine: patched })
      },
    },
    {
      name: 'eval_markdown_table',
      description: 'Вычисляет формулы ячеек (=B2 * 1.15, sum(B2:B5), avg(...)) в обычных Markdown-таблицах (из заметки или переданного текста).',
      inputSchema: schema({
        path: str('Путь к заметке'),
        markdown: str('Альтернатива path: сырой Markdown с таблицей'),
        table_index: num('0-based индекс таблицы (если не указан в заметке, вернёт все таблицы)'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const raw = optStr(args, 'markdown') ?? (await store.readText(await resolveExistingPath(store, reqStr(args, 'path'))))
        const grids = parseMarkdownTables(raw)
        if (!grids.length) throw new ToolError('Markdown-таблицы не найдены')
        const idx = optNum(args, 'table_index')
        if (idx !== undefined) {
          if (!grids[idx]) throw new ToolError(`Таблица #${idx} не найдена (всего: ${grids.length})`)
          return jsonOut({ tableIndex: idx, raw: grids[idx], evaluated: evalTable(grids[idx]) })
        }
        return jsonOut({ tables: grids.map((g, i) => ({ tableIndex: i, raw: g, evaluated: evalTable(g) })) })
      },
    },
    {
      name: 'export_calc_unity',
      description: 'Генерирует JSON для Unity ({ "items": [...] } или плоский массив) и C# обёртку (ScriptableObject + [Serializable] struct) из блока ```calc; при write_to_unity=true сразу записывает в папку проекта Unity.',
      inputSchema: schema({
        path: str('Путь к заметке с блоком ```calc'),
        source: str('Альтернатива path: сырой код calc-блока'),
        block_name: str('Имя блока calc'),
        block_index: num('0-based индекс блока (по умолчанию 0)'),
        flat_json: bool('Плоский JSON-массив (для Newtonsoft.Json) вместо { "items": [...] } (для JsonUtility)'),
        class_name: str('Имя C#-класса (опционально)'),
        write_to_unity: bool('Записать JSON (и опционально C#) в настроенную папку проекта Unity (unityRoot)'),
        export_path: str('Относительный путь внутри unityRoot для JSON (по умолчанию из директивы `export:` блока calc)'),
      }),
      handler: async (args) => {
        const { source } = await resolveCalcSource(store, args)
        const notes = await store.allNotesWithText()
        const res = computeCalc(source, { resolve: makeNoteResolver(notes) })
        if (res.errors.length) throw new ToolError(`Ошибки в calc: ${res.errors.join('; ')}`)
        const table = { columns: res.columns, rows: res.rows, name: res.name, export: res.export }
        const json = toUnityJson(table, { flat: optBool(args, 'flat_json') ?? false })
        const csharp = toCSharpWrapper(table, optStr(args, 'class_name'))
        const csv = toCsv(res)
        let writtenPath: string | null = null
        if (optBool(args, 'write_to_unity')) {
          if (!store.unityRoot) throw new ToolError('Папка проекта Unity (unityRoot) не настроена для активного хранилища.')
          const rel = optStr(args, 'export_path') ?? res.export
          if (!rel) throw new ToolError('Укажите export_path или добавьте директиву `export: Assets/Data/file.json` в блок calc.')
          writtenPath = await writeUnityExport(store.unityRoot, rel, json)
        }
        return jsonOut({ exportPath: res.export ?? null, writtenPath, json, csharp, csv })
      },
    },
    {
      name: 'game_design_blocks',
      description: 'Разбор, валидация конфликтов и экспорт в JSON игровых блоков ```keymap (раскладки управления по контекстам) и ```dialogue (ветвящиеся диалоги с флагами).',
      inputSchema: schema(
        {
          kind: enumProp(['keymap', 'dialogue'], 'Тип блока: keymap или dialogue'),
          path: str('Путь к заметке с блоком'),
          source: str('Альтернатива path: сырой текст блока'),
          block_index: num('0-based индекс блока в заметке (по умолчанию 0)'),
        },
        ['kind'],
      ),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const kind = reqStr(args, 'kind')
        let source = optStr(args, 'source')
        if (source === undefined) {
          const path = await resolveExistingPath(store, reqStr(args, 'path'))
          const blocks = extractFenced(await store.readText(path), kind)
          const idx = optNum(args, 'block_index') ?? 0
          if (blocks[idx] === undefined) throw new ToolError(`Блок \`\`\`${kind} #${idx} не найден в ${path}`)
          source = blocks[idx]
        }
        if (kind === 'keymap') {
          const parsed = parseKeymap(source)
          return jsonOut({ valid: !parsed.issues.some((i) => i.level === 'conflict'), ...parsed, unityJson: JSON.parse(toKeymapJson(parsed)) })
        }
        const parsed = parseDialogue(source)
        return jsonOut({ valid: parsed.issues.length === 0, ...parsed, unityJson: JSON.parse(toDialogueJson(parsed)) })
      },
    },
    {
      name: 'unity_github_tools',
      description: 'Интеграция с Unity и GitHub: чтение/список файлов локального Unity-проекта, аудит ссылок [[unity:...]] в GDD против локальной папки Unity или GitHub-ветки, проверка дрифта спеки и кода (GDD Drift), отметка verified_at.',
      inputSchema: schema(
        {
          action: enumProp(['list_unity_files', 'read_unity_file', 'audit_gdd_local', 'github_request', 'audit_gdd_github', 'check_gdd_drift', 'mark_note_verified'], 'Операция Unity/GitHub'),
          unity_rel_path: str('Относительный путь внутри папки Unity (для read_unity_file)'),
          note_path: str('Путь к GDD-заметке (для check_gdd_drift, mark_note_verified)'),
          gh_action: enumProp(['tree', 'file', 'commits', 'items', 'pr', 'issue'], 'Endpoint /v/<vault>/gh/<action> (для github_request)'),
          gh_params: { description: 'Query-параметры или JSON-тело (для github_request: например { path, repo, branch, method, body })' },
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'mark_note_verified') {
          const path = await resolveExistingPath(store, reqStr(args, 'note_path'))
          const d = new Date()
          const p = (n: number) => String(n).padStart(2, '0')
          const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
          const next = setProperty(await store.readText(path), 'verified_at', stamp)
          await store.writeText(path, next)
          return jsonOut({ ok: true, path, verified_at: stamp })
        }
        if (action === 'list_unity_files') {
          if (!store.unityRoot || !existsSync(store.unityRoot)) throw new ToolError('Локальная папка Unity (unityRoot) не настроена или отсутствует.')
          const files = await listUnityDirFiles(store.unityRoot)
          return jsonOut({ unityRoot: store.unityRoot, count: files.length, files })
        }
        if (action === 'read_unity_file') {
          if (!store.unityRoot) throw new ToolError('Локальная папка Unity (unityRoot) не настроена.')
          const rel = reqStr(args, 'unity_rel_path')
          const file = await readUnityLocalFile(store.unityRoot, rel, false)
          if (!file) throw new ToolError(`Файл не найден в папке Unity: ${rel}`)
          return jsonOut({ path: rel, size: file.size, text: file.text })
        }
        if (action === 'audit_gdd_local') {
          if (!store.unityRoot || !existsSync(store.unityRoot)) throw new ToolError('Локальная папка Unity (unityRoot) не настроена.')
          const s = await store.getVaultSettings()
          const entries = (await listUnityDirFiles(store.unityRoot)).map((p) => ({ path: p, sha: 'local' }))
          const notes = await store.allNotesWithText()
          const referenced = new Set<string>()
          const missingMap = new Map<string, { query: string; notes: string[] }>()
          for (const n of notes) {
            for (const r of extractUnityRefs(n.text)) {
              const hit = resolveUnityPath(r.query, entries, s.githubAssetsRoot)
              if (hit.status === 'found') referenced.add(hit.path.toLowerCase())
              else if (hit.status === 'ambiguous') hit.matches.forEach((m) => referenced.add(m.toLowerCase()))
              else {
                const k = r.query.toLowerCase()
                const cur = missingMap.get(k) ?? { query: r.query, notes: [] }
                if (!cur.notes.includes(n.path)) cur.notes.push(n.path)
                missingMap.set(k, cur)
              }
            }
          }
          const rootPrefix = s.githubAssetsRoot ? `${s.githubAssetsRoot.replace(/^\/+|\/+$/g, '').toLowerCase()}/` : ''
          const undocumented = entries.filter((e) => (!rootPrefix || e.path.toLowerCase().startsWith(rootPrefix)) && !referenced.has(e.path.toLowerCase())).map((e) => e.path)
          return jsonOut({ missingInUnity: [...missingMap.values()], undocumentedAssets: undocumented })
        }

        const s = await store.getVaultSettings()
        const cfg = s.githubRepo && isValidRepo(s.githubRepo) ? { repo: s.githubRepo, branch: isValidBranch(s.githubBranch) ? s.githubBranch : 'main', assetsRoot: s.githubAssetsRoot } : null

        if (action === 'github_request') {
          const ghAction = reqStr(args, 'gh_action')
          const p = (args.gh_params && typeof args.gh_params === 'object' ? args.gh_params : {}) as Record<string, unknown>
          const method = typeof p.method === 'string' ? p.method.toUpperCase() : 'GET'
          const qs = new URLSearchParams()
          const repo = typeof p.repo === 'string' ? p.repo : cfg?.repo
          const branch = typeof p.branch === 'string' ? p.branch : cfg?.branch
          if (repo) qs.set('repo', repo)
          if (branch) qs.set('branch', branch)
          for (const [k, v] of Object.entries(p)) {
            if (['method', 'body', 'repo', 'branch'].includes(k) || v === undefined || v === null) continue
            qs.set(k, String(v))
          }
          const res = await store.vaultServerRequest(`gh/${ghAction}${qs.toString() ? `?${qs.toString()}` : ''}`, {
            method,
            ...(p.body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: typeof p.body === 'string' ? p.body : JSON.stringify(p.body) } : {}),
          })
          const text = await res.text()
          if (!res.ok) throw new ToolError(`GitHub API вернул ${res.status}: ${text}`)
          try {
            return jsonOut(JSON.parse(text))
          } catch {
            return text
          }
        }

        if (!cfg) throw new ToolError('В настройках хранилища не задан githubRepo ("owner/repo").')
        const treeRes = await store.vaultServerRequest(`gh/tree?repo=${encodeURIComponent(cfg.repo)}&branch=${encodeURIComponent(cfg.branch)}`)
        if (!treeRes.ok) throw new ToolError(`Не удалось получить дерево GitHub (${treeRes.status})`)
        const tree = (await treeRes.json()) as GhTreeResponse

        if (action === 'audit_gdd_github') {
          const notes = await store.allNotesWithText()
          const referenced = new Set<string>()
          const missingMap = new Map<string, { query: string; notes: string[] }>()
          for (const n of notes) {
            for (const r of extractUnityRefs(n.text)) {
              const hit = resolveUnityPath(r.query, tree.entries, cfg.assetsRoot)
              if (hit.status === 'found') referenced.add(hit.path.toLowerCase())
              else if (hit.status === 'ambiguous') hit.matches.forEach((m) => referenced.add(m.toLowerCase()))
              else {
                const k = r.query.toLowerCase()
                const cur = missingMap.get(k) ?? { query: r.query, notes: [] }
                if (!cur.notes.includes(n.path)) cur.notes.push(n.path)
                missingMap.set(k, cur)
              }
            }
          }
          const rootPrefix = cfg.assetsRoot ? `${cfg.assetsRoot.replace(/^\/+|\/+$/g, '').toLowerCase()}/` : ''
          const undocumented = tree.entries.filter((e) => (!rootPrefix || e.path.toLowerCase().startsWith(rootPrefix)) && !referenced.has(e.path.toLowerCase())).map((e) => e.path)
          return jsonOut({ repo: cfg.repo, branch: cfg.branch, sha: tree.sha, missingInRepo: [...missingMap.values()], missingInGdd: undocumented })
        }

        // check_gdd_drift
        const notePath = await resolveExistingPath(store, reqStr(args, 'note_path'))
        const noteText = await store.readText(notePath)
        const props = frontmatterProps(noteText)
        const files = await store.listFiles({ includeExcluded: true })
        const entry = files.find((f) => f.path === notePath)
        const rawVer = typeof props.verified_at === 'string' ? Date.parse(props.verified_at.trim().replace(' ', 'T')) : NaN
        const baselineMs = Number.isFinite(rawVer) ? rawVer : (entry?.lastEdit?.at ?? 0)
        const resolvedFiles = extractUnityRefs(noteText)
          .map((r) => resolveUnityPath(r.query, tree.entries, cfg.assetsRoot))
          .filter((h): h is { status: 'found'; path: string; sha: string } => h.status === 'found')
          .map((h) => h.path)
          .slice(0, 10)
        const commits: Record<string, GhCommitInfo | null> = {}
        await Promise.all(
          resolvedFiles.map(async (p) => {
            const r = await store.vaultServerRequest(`gh/commits?repo=${encodeURIComponent(cfg.repo)}&branch=${encodeURIComponent(cfg.branch)}&path=${encodeURIComponent(p)}`)
            commits[p] = r.ok ? (((await r.json()) as { commit?: GhCommitInfo | null }).commit ?? null) : null
          }),
        )
        return jsonOut({ notePath, baselineMs, checkedFiles: resolvedFiles, drift: computeDrift(commits, baselineMs) })
      },
    },
    {
      name: 'manage_comments',
      description: 'Комментарии на полях заметки (CRDT Y.Doc map "comments"): просмотр веток, добавление комментария к фрагменту текста, ответ, отметка resolved/unresolved и удаление ветки или ответа.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'add', 'reply', 'resolve', 'unresolve', 'delete_thread', 'delete_reply'], 'Действие с комментариями'),
          path: str('Путь к заметке (.md)'),
          thread_id: str('ID ветки комментариев'),
          quote: str('Точная цитата текста в заметке для привязки нового комментария (для add)'),
          from_offset: num('Альтернатива quote: начальный 0-based индекс символа (для add)'),
          to_offset: num('Альтернатива quote: конечный 0-based индекс символа (для add)'),
          text: str('Текст комментария или ответа (для add, reply)'),
          reply_at: num('Временная метка ответа `at` (для delete_reply)'),
        },
        ['action', 'path'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const path = await resolveExistingPath(store, reqStr(args, 'path'))
        const docId = await store.idByPathFromMeta(path)
        if (!docId) throw new ToolError(`У файла ${path} нет CRDT docId в метаданных хранилища (нужно подключение к серверу или локальный кэш state/META.bin).`)

        if (action === 'list') {
          let doc: Y.Doc | null = null
          let cleanup: (() => void) | undefined
          if (store.hasSync) {
            doc = await store.syncDoc(docId)
          } else {
            doc = await store.readStateDocReadOnly(docId)
            cleanup = () => doc?.destroy()
          }
          if (!doc) return jsonOut({ path, threads: [] })
          try {
            return jsonOut({ path, docId, threads: threads(doc) })
          } finally {
            cleanup?.()
          }
        }

        const doc = await store.syncDoc(docId)
        if (action === 'add') {
          const commentText = reqStr(args, 'text')
          const body = doc.getText('text').toString()
          let from = optNum(args, 'from_offset')
          let to = optNum(args, 'to_offset')
          const quote = optStr(args, 'quote')
          if (quote !== undefined) {
            const idx = body.indexOf(quote)
            if (idx < 0) throw new ToolError(`Цитата «${quote}» не найдена в синхронизированном тексте заметки ${path}`)
            from = idx
            to = idx + quote.length
          }
          if (from === undefined || to === undefined || to <= from) throw new ToolError('Укажите quote или корректные from_offset < to_offset')
          const id = addThread(doc, anchor(doc, from, to), { author: store.userName, color: 'hsl(188 70% 40%)' }, commentText)
          await store.flushSync()
          return jsonOut({ ok: true, path, threadId: id })
        }

        const threadId = reqStr(args, 'thread_id')
        if (action === 'reply') {
          reply(doc, threadId, store.userName, reqStr(args, 'text'))
        } else if (action === 'resolve' || action === 'unresolve') {
          setResolved(doc, threadId, action === 'resolve')
        } else if (action === 'delete_thread') {
          const ok = removeThread(doc, threadId, store.userName)
          if (!ok) throw new ToolError('Удалить ветку может только её автор (или ветка не найдена).')
        } else if (action === 'delete_reply') {
          const at = optNum(args, 'reply_at')
          if (at === undefined) throw new ToolError('Укажите reply_at для delete_reply')
          const targetThread = threads(doc).find((t) => t.id === threadId)
          const r = targetThread?.replies.find((x) => x.at === at)
          if (!r || !removeReply(doc, threadId, r, store.userName)) throw new ToolError('Не удалось удалить ответ (проверьте reply_at и автора).')
        }
        await store.flushSync()
        return jsonOut({ ok: true, path, threadId, threads: threads(doc) })
      },
    },
    {
      name: 'list_mentions',
      description: 'Ищет все @упоминания пользователя в тексте заметок и комментариях на полях.',
      inputSchema: schema({
        user_name: str('Имя пользователя для поиска (по умолчанию текущее userName)'),
        include_comments: bool('Проверять комментарии (требует локальный кэш state/*.bin или WebSocket CRDT)'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const who = optStr(args, 'user_name') ?? store.userName
        const notes = await store.allNotesWithText()
        const out: { path: string; line: number; snippet: string; inComment: boolean; author?: string; at?: number }[] = []
        const includeComments = optBool(args, 'include_comments') ?? true

        for (const n of notes) {
          const tmp = new Y.Doc()
          tmp.getText('text').insert(0, n.text)
          for (const item of mentionItems(n.id, tmp, who)) {
            out.push({ path: n.path, line: item.line + 1, snippet: item.snippet, inComment: false })
          }
          tmp.destroy()
          if (includeComments && (store.hasSync || store.hasLocal) && n.id) {
            const doc = store.hasSync ? await store.syncDoc(n.id).catch(() => null) : await store.readStateDocReadOnly(n.id)
            if (doc) {
              for (const item of mentionItems(n.id, doc, who)) {
                if (item.inComment) out.push({ path: n.path, line: item.line + 1, snippet: item.snippet, inComment: true, author: item.author, at: item.at })
              }
              if (!store.hasSync) doc.destroy()
            }
          }
        }
        return jsonOut({ user: who, count: out.length, mentions: out })
      },
    },
    {
      name: 'list_peers',
      description: 'Показывает кто из коллег сейчас онлайн в хранилище (и какую заметку открыл), а также известный список участников команды.',
      inputSchema: schema({}),
      annotations: { readOnlyHint: true },
      handler: async () => {
        const people: (Person & { lastSeen?: number })[] = []
        const online: { clientId: number; name: string; color?: string; doc?: string }[] = []
        const meta = await store.getMetaDoc({ live: store.hasSync })
        if (meta) {
          try {
            for (const [name, p] of peopleOf(meta.doc).entries()) people.push({ name, color: p.color, lastSeen: p.lastSeen })
          } finally {
            meta.cleanup?.()
          }
        }
        if (store.hasSync) {
          const client = await store.ensureSync()
          for (const [clientId, state] of client.awareness.getStates()) {
            if (clientId === client.awareness.clientID || !state.user) continue
            const u = state.user as { name?: string; color?: string }
            online.push({ clientId, name: u.name ?? '', color: u.color, doc: state.doc as string | undefined })
          }
        }
        return jsonOut({ me: store.userName, online, knownPeople: people })
      },
    },
    {
      name: 'manage_history',
      description: 'История версий файла или настроек хранилища (`meta:settings`): список изменений с сервера и локальных снимков File Recovery, просмотр построчного diff и восстановление выбранной версии.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'diff', 'restore'], 'Действие с историей версий'),
          path: str('Путь к файлу (или "meta:settings" для истории настроек хранилища)'),
          version_index: num('0-based индекс версии из list (новейшие первые, для diff и restore)'),
        },
        ['action', 'path'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const rawTarget = reqStr(args, 'path')
        const isMeta = rawTarget.startsWith('meta:')
        const resolvedPath = isMeta ? rawTarget : await resolveExistingPath(store, rawTarget)
        const docId = isMeta ? rawTarget : await store.idByPathFromMeta(resolvedPath)

        type HistEntry = { source: 'server' | 'local'; author: string; started: number; ended: number; before: string; after: string }
        const entries: HistEntry[] = []

        if (docId && (store.userKey || (store.serverUrl && store.vaultId))) {
          const res = await store.vaultServerRequest(`history/${encodeURIComponent(docId)}`).catch(() => null)
          if (res?.ok) {
            const list = (await res.json()) as { author: string; started: number; ended: number; before: string; after: string }[]
            for (const c of list) entries.push({ source: 'server', ...c })
          }
        }
        if (!isMeta && docId) {
          const snaps = await store.readLocalSnapshots(docId)
          const current = await store.readText(resolvedPath).catch(() => '')
          for (let i = 0; i < snaps.length; i++) {
            const before = snaps[i].text
            const after = snaps[i + 1]?.text ?? current
            if (before !== after) entries.push({ source: 'local', author: 'Локальный снимок', started: snaps[i].at, ended: snaps[i].at, before, after })
          }
        }
        entries.sort((a, b) => b.started - a.started)

        if (action === 'list') {
          return jsonOut({
            target: resolvedPath,
            docId: docId ?? null,
            count: entries.length,
            versions: entries.map((e, i) => ({
              index: i,
              source: e.source,
              author: e.author,
              started: e.started,
              ended: e.ended,
              addedLines: lineDiff(e.before, e.after).filter((l) => l.kind === '+').length,
              removedLines: lineDiff(e.before, e.after).filter((l) => l.kind === '-').length,
            })),
          })
        }

        const idx = optNum(args, 'version_index') ?? 0
        const target = entries[idx]
        if (!target) throw new ToolError(`Версия с индексом ${idx} не найдена (всего: ${entries.length})`)
        if (action === 'diff') {
          return jsonOut({ target: resolvedPath, versionIndex: idx, author: target.author, started: target.started, hunks: hunks(lineDiff(target.before, target.after)) })
        }

        if (isMeta) {
          const mapName = rawTarget.slice(5)
          const meta = await store.getMetaDoc({ live: true })
          if (!meta?.writable) throw new ToolError('Для отката мета-настроек нужен WebSocket CRDT с правами записи.')
          const saved = (target.before.trim() ? JSON.parse(target.before) : {}) as Record<string, unknown>
          const map = meta.doc.getMap<unknown>(mapName)
          meta.doc.transact(() => {
            for (const k of [...map.keys()]) if (!(k in saved)) map.delete(k)
            for (const [k, v] of Object.entries(saved)) map.set(k, v)
          })
          await store.flushSync()
          return jsonOut({ ok: true, restored: rawTarget, versionIndex: idx })
        }
        await store.writeText(resolvedPath, target.before)
        return jsonOut({ ok: true, restored: resolvedPath, versionIndex: idx })
      },
    },
    {
      name: 'manage_bookmarks',
      description: 'Управление закладками хранилища (файлы, папки, поиски, заголовки, блоки, граф, ссылки и группы) — работает с CRDT и .obsidian/bookmarks.json.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'add', 'remove', 'update', 'move'], 'Операция с закладками'),
          kind: enumProp(['file', 'folder', 'search', 'heading', 'block', 'graph', 'link', 'group'], 'Тип закладки (для add)'),
          path: str('Путь файла или папки (для file, folder, heading, block, graph)'),
          query: str('Поисковый запрос (для kind=search)'),
          heading: str('Текст заголовка (для kind=heading)'),
          block: str('Block ID без ^ (для kind=block)'),
          url: str('URL (для kind=link)'),
          title: str('Заголовок закладки или имя группы'),
          group_id: str('ID группы закладок (для add/move)'),
          index: num('0-based индекс закладки (для remove, update, move)'),
          before_index: num('Целевой индекс вставки (для move)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'list') {
          const { source, items } = await store.getBookmarks()
          return jsonOut({ source, count: items.length, items, tree: bookmarkTree(items) })
        }

        const writeObsidianBookmarks = async (items: Bookmark[]) => {
          if (!(await store.hasObsidianFolder())) return
          const files = await store.listFiles({ includeExcluded: true })
          const idToPath = new Map(files.map((f) => [f.id ?? f.path, f.path]))
          const existing = await store.readObsidianJson('bookmarks.json')
          const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {}
          await store.writeObsidianFile('bookmarks.json', JSON.stringify({ ...base, items: bookmarksToObsidian(items, (id) => idToPath.get(id) ?? id) }, null, 2) + '\n')
        }

        const meta = store.hasSync ? (store.hasLocal ? await store.tryLiveMeta() : await store.getMetaDoc({ live: true })) : null
        const items = meta?.writable ? meta.doc.getArray<Bookmark>('bookmarks').toArray() : (await store.getBookmarks()).items
        const nextItems = [...items]

        if (action === 'add') {
          const kind = reqStr(args, 'kind') as Bookmark['kind']
          const title = optStr(args, 'title')
          const group = optStr(args, 'group_id')
          let b: Bookmark
          if (kind === 'file' || kind === 'heading' || kind === 'block') {
            const p = await resolveExistingPath(store, reqStr(args, 'path'))
            const id = (await store.idByPathFromMeta(p)) ?? p
            b =
              kind === 'heading'
                ? { kind: 'heading', id, heading: reqStr(args, 'heading') }
                : kind === 'block'
                  ? { kind: 'block', id, block: reqStr(args, 'block').replace(/^\^/, '') }
                  : { kind: 'file', id }
          } else if (kind === 'folder') {
            b = { kind: 'folder', path: folderPrefix(reqStr(args, 'path')).replace(/\/+$/, '') }
          } else if (kind === 'search') {
            b = { kind: 'search', query: reqStr(args, 'query') }
          } else if (kind === 'graph') {
            const p = optStr(args, 'path') ? await resolveExistingPath(store, optStr(args, 'path')!) : undefined
            const id = p ? ((await store.idByPathFromMeta(p)) ?? p) : undefined
            b = { kind: 'graph', ...(id ? { id } : {}) }
          } else if (kind === 'link') {
            b = { kind: 'link', url: reqStr(args, 'url') }
          } else {
            b = { kind: 'group', id: crypto.randomUUID().slice(0, 8), title: title ?? 'Группа' }
          }
          if (title && b.kind !== 'group') b = { ...b, title }
          if (group) b = { ...b, group }
          if (b.kind === 'group' || !nextItems.some((x) => bookmarkKey(x) === bookmarkKey(b))) nextItems.push(b)
        } else {
          const index = optNum(args, 'index')
          if (index === undefined || !nextItems[index]) throw new ToolError(`Закладка с индексом ${index} не найдена`)
          if (action === 'remove') {
            const target = nextItems[index]
            const gone = new Set([index, ...(target.kind === 'group' ? groupMembers(nextItems, target.id) : [])])
            const filtered = nextItems.filter((_, i) => !gone.has(i))
            nextItems.splice(0, nextItems.length, ...filtered)
          } else if (action === 'update') {
            nextItems[index] = { ...nextItems[index], ...(optStr(args, 'title') !== undefined ? { title: optStr(args, 'title') } : {}) }
          } else if (action === 'move') {
            const b = nextItems[index]
            const group = optStr(args, 'group_id')
            const before = optNum(args, 'before_index')
            if (b.kind === 'group' && isInGroup(nextItems, group, b.id)) throw new ToolError('Нельзя вложить группу в саму себя')
            const { group: _old, ...rest } = b
            let at = before ?? nextItems.length
            if (at > index) at--
            nextItems.splice(index, 1)
            nextItems.splice(Math.max(0, at), 0, group ? { ...rest, group } : rest)
          }
        }

        if (meta?.writable) {
          const arr = meta.doc.getArray<Bookmark>('bookmarks')
          meta.doc.transact(() => {
            arr.delete(0, arr.length)
            arr.push(nextItems)
          })
          await store.flushSync()
        }
        await writeObsidianBookmarks(nextItems)
        if (!meta?.writable && !(await store.hasObsidianFolder())) {
          throw new ToolError('Нет ни .obsidian/bookmarks.json, ни WebSocket CRDT с правами записи для сохранения закладок.')
        }
        return jsonOut({ ok: true, count: nextItems.length, items: nextItems })
      },
    },
    {
      name: 'manage_settings',
      description: 'Чтение и изменение настроек хранилища (шаблоны, ежедневные заметки, ссылки, вложения, timezone, GitHub), конфигов .obsidian/*.json, модулей ядра CORE_PLUGINS и инициализация папки .obsidian/.',
      inputSchema: schema(
        {
          action: enumProp(['get_vault_settings', 'set_vault_settings', 'get_obsidian_config', 'set_obsidian_config', 'get_core_plugins', 'set_core_plugin', 'init_obsidian_folder'], 'Операция с настройками'),
          patch: { description: 'Объект с обновляемыми полями (для set_vault_settings или set_obsidian_config)' },
          obsidian_file: enumProp(OBSIDIAN_FILES, 'Файл конфигурации внутри .obsidian/ (для get/set_obsidian_config)'),
          plugin_id: enumProp(CORE_PLUGINS.map((p) => p.id), 'ID модуля ядра (для set_core_plugin)'),
          enabled: bool('Включить или выключить модуль (для set_core_plugin)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'get_vault_settings') return jsonOut(await store.getVaultSettings())
        if (action === 'set_vault_settings') {
          if (!args.patch || typeof args.patch !== 'object' || Array.isArray(args.patch)) throw new ToolError('Передайте объект patch')
          return jsonOut(await store.setVaultSettings(args.patch as Partial<VaultSettings>))
        }
        if (action === 'init_obsidian_folder') {
          const state = await store.buildBridgeState()
          for (const file of OBSIDIAN_FILES) {
            const existing = await store.readObsidianJson(file)
            await store.writeObsidianFile(file, JSON.stringify(toObsidian(file, state, existing), null, 2) + '\n')
          }
          return jsonOut({ ok: true, initialized: OBSIDIAN_FILES })
        }
        if (action === 'get_obsidian_config') {
          const file = reqStr(args, 'obsidian_file') as ObsidianFile
          return jsonOut({ file, exists: await store.hasObsidianFolder(), content: await store.readObsidianJson(file) })
        }
        if (action === 'set_obsidian_config') {
          const file = reqStr(args, 'obsidian_file') as ObsidianFile
          if (args.patch === undefined) throw new ToolError('Передайте patch')
          const current = await store.readObsidianJson(file)
          const next = Array.isArray(args.patch) ? args.patch : Array.isArray(current) ? args.patch : { ...current, ...(args.patch as Record<string, unknown>) }
          await store.writeObsidianFile(file, JSON.stringify(next, null, 2) + '\n')
          return jsonOut({ ok: true, file, content: next })
        }
        if (action === 'get_core_plugins') {
          const state = await store.buildBridgeState()
          return jsonOut({
            plugins: CORE_PLUGINS.map((p) => ({ id: p.id, label: p.label, enabled: state.core[p.id] !== false })),
          })
        }
        const id = reqStr(args, 'plugin_id') as CorePluginId
        const enabled = optBool(args, 'enabled')
        if (enabled === undefined) throw new ToolError('Укажите boolean параметр enabled')
        if (store.hasSync) {
          const m = store.hasLocal ? await store.tryLiveMeta() : await store.getMetaDoc({ live: true })
          if (m?.writable) {
            const map = m.doc.getMap<boolean>('corePlugins')
            if (enabled) map.delete(id)
            else map.set(id, false)
            await store.flushSync()
          }
        }
        if (await store.hasObsidianFolder()) {
          const state = await store.buildBridgeState()
          state.core[id] = enabled
          const existing = await store.readObsidianJson('core-plugins.json')
          await store.writeObsidianFile('core-plugins.json', JSON.stringify(toObsidian('core-plugins.json', state, existing), null, 2) + '\n')
        }
        return jsonOut({ ok: true, pluginId: id, enabled })
      },
    },
    {
      name: 'manage_snippets',
      description: 'Управление CSS-сниппетами (.obsidian/snippets/*.css и CRDT meta "snippets"): список, чтение, запись, удаление, переименование и включение/выключение в appearance.json.',
      inputSchema: schema(
        {
          action: enumProp(['list', 'read', 'write', 'delete', 'rename', 'toggle'], 'Действие со сниппетом'),
          name: str('Имя сниппета (без .css)'),
          new_name: str('Новое имя (для rename)'),
          css: str('CSS-код (для write)'),
          enabled: bool('Включить или выключить сниппет (для toggle)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        const meta = await store.getMetaDoc()
        const crdtSnippets: Record<string, string> = meta ? meta.doc.getMap<string>('snippets').toJSON() : {}
        meta?.cleanup?.()
        const obsFiles = (await store.listObsidianDir('snippets')) ?? []
        const appJson = (await store.readObsidianJson('appearance.json')) as Record<string, unknown>
        const enabledList = Array.isArray(appJson.enabledCssSnippets) ? appJson.enabledCssSnippets.map(String) : []

        if (action === 'list') {
          const names = new Set([...Object.keys(crdtSnippets), ...obsFiles.map((f) => f.replace(/\.css$/i, ''))])
          return jsonOut({
            snippets: [...names].sort().map((n) => ({ name: n, enabled: enabledList.includes(n), inObsidian: obsFiles.includes(`${n}.css`), inCrdt: n in crdtSnippets })),
          })
        }
        const name = reqStr(args, 'name').replace(/\.css$/i, '')
        if (action === 'read') {
          const disk = await store.readObsidianFile(`snippets/${name}.css`).catch(() => null)
          const css = disk ?? crdtSnippets[name]
          if (css === undefined) throw new ToolError(`Сниппет «${name}» не найден`)
          return jsonOut({ name, enabled: enabledList.includes(name), css })
        }
        if (action === 'write') {
          const css = optStr(args, 'css') ?? ''
          if (await store.hasObsidianFolder()) await store.writeObsidianFile(`snippets/${name}.css`, css)
          if (store.hasSync) {
            const m = store.hasLocal ? await store.tryLiveMeta() : await store.getMetaDoc({ live: true })
            if (m?.writable) {
              m.doc.getMap<string>('snippets').set(name, css)
              await store.flushSync()
            }
          }
          return jsonOut({ ok: true, name })
        }
        if (action === 'delete') {
          if (await store.hasObsidianFolder()) await store.deleteObsidianFile(`snippets/${name}.css`).catch(() => {})
          if (store.hasSync) {
            const m = store.hasLocal ? await store.tryLiveMeta() : await store.getMetaDoc({ live: true })
            if (m?.writable) {
              m.doc.getMap<string>('snippets').delete(name)
              await store.flushSync()
            }
          }
          return jsonOut({ ok: true, deleted: name })
        }
        if (action === 'rename') {
          const nextName = reqStr(args, 'new_name').replace(/\.css$/i, '')
          const disk = await store.readObsidianFile(`snippets/${name}.css`).catch(() => null)
          const css = disk ?? crdtSnippets[name]
          if (css === undefined) throw new ToolError(`Сниппет «${name}» не найден`)
          if (await store.hasObsidianFolder()) {
            await store.writeObsidianFile(`snippets/${nextName}.css`, css)
            await store.deleteObsidianFile(`snippets/${name}.css`).catch(() => {})
          }
          if (store.hasSync) {
            const m = store.hasLocal ? await store.tryLiveMeta() : await store.getMetaDoc({ live: true })
            if (m?.writable) {
              m.doc.transact(() => {
                m.doc.getMap<string>('snippets').set(nextName, css)
                m.doc.getMap<string>('snippets').delete(name)
              })
              await store.flushSync()
            }
          }
          return jsonOut({ ok: true, from: name, to: nextName })
        }
        // toggle
        const on = optBool(args, 'enabled')
        if (on === undefined) throw new ToolError('Укажите boolean параметр enabled')
        const nextEnabled = enabledList.filter((x) => x !== name)
        if (on) nextEnabled.push(name)
        await store.writeObsidianFile('appearance.json', JSON.stringify({ ...appJson, enabledCssSnippets: nextEnabled }, null, 2) + '\n')
        return jsonOut({ ok: true, name, enabled: on, enabledCssSnippets: nextEnabled })
      },
    },
    {
      name: 'manage_plugins',
      description: 'Управление командными JS-плагинами Bedrock (PLUGINS.md, CRDT meta "plugins") и плагинами сообщества Obsidian (.obsidian/plugins/<id>/data.json и community-plugins.json).',
      inputSchema: schema(
        {
          action: enumProp(['list_team', 'install_team', 'remove_team', 'list_community', 'toggle_community', 'read_community_data', 'write_community_data'], 'Действие с плагинами'),
          id: str('Идентификатор плагина'),
          code: str('Полный JS-код однофайлового плагина Bedrock (для install_team)'),
          name: str('Имя плагина (опционально для install_team, если не указано в // @name)'),
          enabled: bool('Включить/выключить плагин сообщества (для toggle_community)'),
          data: { description: 'JSON-данные для data.json плагина сообщества (для write_community_data)' },
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'list_team') return jsonOut({ plugins: await store.listTeamPlugins() })
        if (action === 'install_team') {
          const code = reqStr(args, 'code')
          const header = parseHeader(code)
          const name = header.name || optStr(args, 'name') || 'Plugin'
          const id = pluginId(header.id || optStr(args, 'id') || name)
          const manifest: PluginManifest = {
            name,
            version: header.version ?? '1.0.0',
            description: header.description ?? '',
            author: header.author ?? store.userName,
            code,
          }
          const m = await store.getMetaDoc({ live: true })
          if (!m?.writable) throw new ToolError('Для установки командного плагина требуется WebSocket CRDT с правами записи.')
          m.doc.getMap<PluginManifest>('plugins').set(id, manifest)
          await store.flushSync()
          return jsonOut({ ok: true, id, manifest: { ...manifest, codeLength: code.length } })
        }
        if (action === 'remove_team') {
          const id = reqStr(args, 'id')
          const m = await store.getMetaDoc({ live: true })
          if (!m?.writable) throw new ToolError('Для удаления командного плагина требуется WebSocket CRDT с правами записи.')
          m.doc.getMap<PluginManifest>('plugins').delete(id)
          await store.flushSync()
          return jsonOut({ ok: true, removed: id })
        }

        const enabledIds = (await store.readObsidianJson('community-plugins.json')) as string[]
        const installedDirs = (await store.listObsidianDir('plugins')) ?? []
        if (action === 'list_community') {
          return jsonOut({
            enabled: Array.isArray(enabledIds) ? enabledIds : [],
            installed: installedDirs,
          })
        }
        const id = reqStr(args, 'id')
        if (action === 'toggle_community') {
          const on = optBool(args, 'enabled')
          if (on === undefined) throw new ToolError('Укажите boolean параметр enabled')
          const next = (Array.isArray(enabledIds) ? enabledIds : []).filter((x) => x !== id)
          if (on) next.push(id)
          await store.writeObsidianFile('community-plugins.json', JSON.stringify(next, null, 2) + '\n')
          return jsonOut({ ok: true, id, enabled: on, communityPlugins: next })
        }
        if (action === 'read_community_data') {
          const raw = await store.readObsidianFile(`plugins/${id}/data.json`)
          return jsonOut({ id, data: raw ? JSON.parse(raw) : null })
        }
        await store.writeObsidianFile(`plugins/${id}/data.json`, JSON.stringify(args.data ?? {}, null, 2) + '\n')
        return jsonOut({ ok: true, id })
      },
    },
    {
      name: 'manage_publish',
      description: 'Управление публикацией публичного сайта Bedrock (/site/<vault>/): настройки сайта, пароль сайта, список опубликованных заметок, флаг publish у заметки и файл publish.css.',
      inputSchema: schema(
        {
          action: enumProp(['get_settings', 'set_settings', 'list_published', 'set_note_published', 'set_password', 'read_publish_css', 'write_publish_css'], 'Действие публикации'),
          patch: { description: 'Объект настроек { enabled?, title?, homepage?, theme?, lang?, noindex?, includeFolders?, excludeFolders? }' },
          path: str('Путь к заметке (для set_note_published)'),
          published: bool('true / false или null/опущено чтобы сбросить к правилу папки (для set_note_published)'),
          password: str('Новый пароль сайта (пустая строка снимает пароль; для set_password)'),
          css: str('Содержимое publish.css (для write_publish_css)'),
        },
        ['action'],
      ),
      handler: async (args) => {
        const action = reqStr(args, 'action')
        if (action === 'read_publish_css') {
          const exists = await store.fileExists('publish.css')
          return jsonOut({ exists, css: exists ? await store.readText('publish.css') : '' })
        }
        if (action === 'write_publish_css') {
          await store.writeText('publish.css', optStr(args, 'css') ?? '')
          return jsonOut({ ok: true, path: 'publish.css' })
        }
        if (action === 'set_note_published') {
          const path = await resolveExistingPath(store, reqStr(args, 'path'))
          const val = args.published === null || args.published === undefined ? null : Boolean(args.published)
          const next = setProperty(await store.readText(path), 'publish', val)
          await store.writeText(path, next)
          return jsonOut({ ok: true, path, publish: val })
        }

        const readSiteSettings = async () => {
          const m = await store.getMetaDoc()
          if (!m) return {} as Record<string, unknown>
          try {
            return m.doc.getMap<unknown>('publish').toJSON()
          } finally {
            m.cleanup?.()
          }
        }
        if (action === 'get_settings') {
          const s = await readSiteSettings()
          const siteUrl = store.serverUrl && store.vaultId ? `${store.serverUrl}/site/${store.vaultId}/` : null
          return jsonOut({ siteUrl, settings: { ...s, password: s.password ? '(установлен)' : undefined } })
        }
        if (action === 'list_published') {
          const s = await readSiteSettings()
          const inc = (Array.isArray(s.includeFolders) ? s.includeFolders : []).map((f) => folderPrefix(String(f)))
          const exc = (Array.isArray(s.excludeFolders) ? s.excludeFolders : []).map((f) => folderPrefix(String(f)))
          const byFolder = (p: string) => inc.some((f) => p.startsWith(f)) && !exc.some((f) => p.startsWith(f))
          const notes = await store.allNotesWithText()
          const list = notes.map((n) => {
            const flag = n.props.publish
            const published = flag === true || (flag !== false && byFolder(n.path))
            return { path: n.path, published, explicitFlag: typeof flag === 'boolean' ? flag : null }
          })
          return jsonOut({ total: list.length, publishedCount: list.filter((x) => x.published).length, notes: list })
        }

        const m = await store.getMetaDoc({ live: true })
        if (!m?.writable) throw new ToolError('Для изменения настроек публикации требуется WebSocket CRDT с правами записи.')
        const map = m.doc.getMap<unknown>('publish')
        if (action === 'set_password') {
          const pwd = optStr(args, 'password') ?? ''
          if (!pwd) map.delete('password')
          else map.set('password', await hashSitePassword(pwd))
          await store.flushSync()
          return jsonOut({ ok: true, passwordSet: Boolean(pwd) })
        }
        if (!args.patch || typeof args.patch !== 'object' || Array.isArray(args.patch)) throw new ToolError('Передайте объект patch')
        m.doc.transact(() => {
          for (const [k, v] of Object.entries(args.patch as Record<string, unknown>)) {
            if (k === 'password') continue
            if (v === '' || v === false || v === null || v === undefined) map.delete(k)
            else map.set(k, v)
          }
        })
        await store.flushSync()
        return jsonOut({ ok: true, settings: map.toJSON() })
      },
    },
  ]
}
