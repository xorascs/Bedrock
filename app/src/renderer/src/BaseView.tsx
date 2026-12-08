import { ArrowDown, ArrowUp, Calendar, ChevronDown, ChevronRight, ClipboardCopy, Download, Eye, EyeOff, FileCode2, FilePlus, LayoutGrid, List, Map as MapIcon, Plus, Settings2, SquareKanban, Table, Trash2, X } from 'lucide'
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import './bases/bases-extra.css'
import { type Document, parseDocument } from 'yaml'
import type * as Y from 'yjs'
import { applyTextDiff } from '../../../../shared/diff.ts'
import { type BaseConfig, type BaseView as View, columnLabel, groupId, newNoteDefaults, normalize, propertyOptions, safeNoteName, parseBase, parseCoords, placeCard, type Row, runView, splitSwimlanes, SUMMARIES, SUMMARY_LABELS, type ViewType } from './bases/base'
import { BaseMap } from './bases/BaseMap'
import { CalendarView } from './bases/CalendarView'
import DOMPurify from 'dompurify'
import { DateValue, display, Duration, type FileInfo, FileRef, Link, Rich } from './bases/expr'
import { toCSharpWrapper, toUnityJson, unityClassName } from '../../../../shared/unityExport.ts'
import { extractUnityRefs, type GhItemKind, resolveUnityPath } from '../../../../shared/github.ts'
import { ensureGithubTree, getGhItemCached, getTreeState, githubConfig, githubVersion, openBalancePrDialog, openUnityPreview, subscribeGithub } from './githubClient'
import { FilterEditor } from './bases/FilterEditor'
import { Kanban } from './bases/Kanban'
import { confirmDialog } from './ConfirmDialog'
import { notify } from './notice'
import { showContextMenu } from './ContextMenu'
import { downloadBlob } from './download'
import { Icon } from './Icon'
import { displayName } from './links'
import { iconByName } from './plugins'
import { applyTemplateProperties, parsePropsYaml, readFrontmatter, YAML_STYLE } from './properties'
import { inferKind, propertyType } from './propertyTypes'
import { fillTemplate } from './templates'
import { useDocVersion } from './useDoc'
import { fileUrl, mediaKind, type Vault } from './vault'
import { tx } from './i18n.ts'

type Props = {
  vault: Vault
  /** The base's YAML (a .base file or a ```base block). */
  text: string
  /** Writes new YAML; without it the view settings are read-only (code blocks). */
  setText?: (next: string) => void
  /** `this` in formulas: the base file, or the note embedding it. */
  selfPath?: string
  /** Embeds: show only this view (by name), compact. */
  fixedView?: string
  embedded?: boolean
  open: (target: string) => void
  openFile: (id: string) => void
}

const VIEW_ICONS = { table: Table, cards: LayoutGrid, list: List, kanban: SquareKanban, calendar: Calendar, map: MapIcon }
const VIEW_NAMES: Record<ViewType, string> = { table: tx('Таблица'), cards: tx('Карточки'), list: tx('Список'), kanban: tx('Канбан'), calendar: tx('Календарь'), map: tx('Карта') }
const FILE_COLUMNS = ['file.name', 'file.basename', 'file.path', 'file.folder', 'file.ext', 'file.size', 'file.ctime', 'file.mtime', 'file.tags', 'file.links', 'file.backlinks']

let lastStats: Record<string, { ctime: number; mtime: number; size: number }> = {}

/** File times and sizes from disk, refreshed shortly after the vault changes. */
function useStats(vault: Vault) {
  const [stats, setStats] = useState(lastStats)
  useEffect(() => {
    const t = setTimeout(() => void window.bedrock.stats().then((s) => setStats((lastStats = s))), 400)
    return () => clearTimeout(t)
  }, [vault, vault.version])
  return stats
}

/** A .base file opened in a tab. */
export function BaseFile({ doc, ...rest }: Omit<Props, 'text' | 'setText'> & { doc: Y.Doc }) {
  useDocVersion(doc)
  const ytext = doc.getText('text')
  return <BaseView {...rest} text={ytext.toString()} setText={(next) => applyTextDiff(ytext, next)} />
}

/** Obsidian Bases: the vault's files as a table, cards or a list, filtered and computed by the base's YAML. */
export function BaseView({ vault, text, setText, selfPath, fixedView, embedded, open, openFile }: Props) {
  const version = useSyncExternalStore(vault.subscribe, () => vault.version)
  const ghVer = useSyncExternalStore(subscribeGithub, githubVersion)
  const stats = useStats(vault)
  const { config, error } = useMemo(() => parseBase(text), [text])
  const isGithubSource = config.source === 'github'
  const ghCfg = githubConfig(vault)
  const [chosen, setChosen] = useState(0)
  const index = fixedView ? Math.max(0, config.views.findIndex((v) => v.name === fixedView)) : Math.min(chosen, config.views.length - 1)
  const view = config.views[index]
  const [query, setQuery] = useState('')
  const [settings, setSettings] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (isGithubSource && ghCfg && !getTreeState(ghCfg)) void ensureGithubTree(false, ghCfg)
  }, [isGithubSource, ghCfg?.repo, ghCfg?.branch]) // eslint-disable-line react-hooks/exhaustive-deps

  const { files, ghBacklinks } = useMemo(() => {
    if (!isGithubSource) return { files: vault.baseFiles(stats), ghBacklinks: undefined }
    const tree = getTreeState(ghCfg)
    const entries = tree?.entries ?? []
    const rootPrefix = ghCfg?.assetsRoot ? `${ghCfg.assetsRoot.toLowerCase()}/` : ''
    const filtered = rootPrefix ? entries.filter((e) => e.path.toLowerCase().startsWith(rootPrefix)) : entries
    const back = new Map<string, string[]>()
    for (const n of vault.list()) {
      if (!n.path.endsWith('.md')) continue
      for (const ref of extractUnityRefs(vault.text(n.id))) {
        const hit = resolveUnityPath(ref.query, entries, ghCfg?.assetsRoot)
        if (hit.status === 'found') {
          const list = back.get(hit.path) ?? []
          if (!list.includes(n.path)) list.push(n.path)
          back.set(hit.path, list)
        }
      }
    }
    const virtualFiles: FileInfo[] = filtered.map((e) => ({
      path: e.path,
      ctime: 0,
      mtime: 0,
      size: e.size ?? 0,
      tags: [],
      links: [],
      embeds: [],
      props: { sha: e.sha.slice(0, 7), documented: (back.get(e.path)?.length ?? 0) > 0 },
    }))
    return { files: virtualFiles, ghBacklinks: (p: string) => back.get(p) ?? [] }
  }, [isGithubSource, vault, version, stats, ghVer, ghCfg?.repo, ghCfg?.branch, ghCfg?.assetsRoot]) // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo(() => {
    const resolve = (t: string) => {
      const id = vault.resolve(t)
      return id ? (vault.entry(id)?.path ?? null) : null
    }
    return runView(config, view, { files, self: files.find((f) => f.path === selfPath), resolve, backlinks: ghBacklinks })
  }, [config, view, files, selfPath, vault, ghBacklinks])

  /** Edits the YAML through its syntax tree, so comments and the rest of the file stay as written. */
  const edit = setText
    ? (mutate: (d: Document) => void) => {
        const d = parseDocument(text)
        if (d.errors.length) return void notify(tx('Сначала исправьте ошибку в YAML базы'))
        if (!d.has('views')) d.set('views', d.createNode(config.views))
        mutate(d)
        setText(d.toString(YAML_STYLE))
      }
    : undefined
  const viewPath = (...rest: (string | number)[]) => ['views', index, ...rest]

  const rawColumns = view.order?.length ? view.order : ['file.name']
  const columns = result.columns
  const q = query.trim().toLowerCase()
  const groups = q
    ? result.groups
        .map((g) => ({ ...g, rows: g.rows.filter((r) => r.file.path.toLowerCase().includes(q) || Object.values(r.values).some((v) => display(v).toLowerCase().includes(q))) }))
        .filter((g) => g.rows.length)
    : result.groups
  const grouped = !!view.groupBy?.property
  const hidden = new Set(grouped ? (view.hiddenGroups ?? []).map(String) : [])
  const visible = groups.filter((g) => !hidden.has(groupId(g.key)))
  const shown = visible.reduce((n, g) => n + g.rows.length, 0)
  const [collapsed, toggleCollapsed] = useCollapsed(`bedrock.base.collapsed:${selfPath ?? ''}:${view.name}`)
  const allGroupIds = result.groups.map((g) => groupId(g.key))
  const isFolded = (key: unknown) => grouped && collapsed.has(groupId(key))

  const setHidden = (next: string[]) => edit?.((d) => (next.length ? d.setIn(viewPath('hiddenGroups'), d.createNode(next)) : d.deleteIn(viewPath('hiddenGroups'))))
  const showHidden = (e: React.MouseEvent) =>
    showContextMenu(e, [
      ...[...hidden].map((h) => ({ label: h || tx('(пусто)'), icon: Eye, run: () => setHidden([...hidden].filter((x) => x !== h)) })),
      { separator: true as const },
      { label: tx('Показать все'), run: () => setHidden([]) },
    ])

  const groupHead = (key: unknown, count: number, withLabel: boolean) => {
    const id = groupId(key)
    return (
      <>
        <button className="icon-btn base-fold" title={collapsed.has(id) ? tx('Развернуть') : tx('Свернуть')} aria-label={collapsed.has(id) ? tx('Развернуть') : tx('Свернуть')} onClick={() => toggleCollapsed(id)}>
          <Icon icon={collapsed.has(id) ? ChevronRight : ChevronDown} size={13} />
        </button>
        {withLabel && <><span className="muted">{columnLabel(config, normalize(view.groupBy!.property))}:</span> </>}
        <Value value={key} vault={vault} open={open} openPath={openPath} empty={tx("(пусто)")} /> <span className="base-count muted">{count}</span>
        {edit && <button className="icon-btn base-hide" title={tx("Скрыть группу")} aria-label={tx("Скрыть группу")} onClick={() => setHidden([...hidden, id])}><Icon icon={EyeOff} size={12} /></button>}
      </>
    )
  }

  const moveCard = (
    path: string,
    from: string,
    to: string,
    index: number,
    shownTo: string[],
    sample?: Row,
    lane?: { from: string; to: string; sample?: Row },
  ) => {
    const prop = normalize(view.groupBy!.property)
    const id = vault.idByPath(path)
    if (from !== to) {
      if (!prop.startsWith('note.')) return void notify(tx('Колонки по этому свойству нельзя менять перетаскиванием'))
      if (!id || !path.endsWith('.md')) return
      const key = prop.slice('note.'.length)
      // a card from that column carries the exact value (a [[link]], a list); an empty column only has its name
      vault.setProperty(id, key, to === '' ? null : sample ? sample.file.props[key] : parseInput(to, false))
    }
    if (lane && lane.from !== lane.to && view.swimlaneBy) {
      const lProp = normalize(view.swimlaneBy)
      if (!lProp.startsWith('note.')) return void notify(tx('Дорожки по этому свойству нельзя менять перетаскиванием'))
      if (!id || !path.endsWith('.md')) return
      const lKey = lProp.slice('note.'.length)
      vault.setProperty(id, lKey, lane.to === '' ? null : lane.sample ? lane.sample.file.props[lKey] : parseInput(lane.to, false))
    }
    edit?.((d) => {
      d.setIn(viewPath('cardOrder', to), d.createNode(placeCard(shownTo, path, index)))
      if (from === to) return
      const rest = (view.cardOrder?.[from] ?? []).filter((p) => p !== path)
      if (rest.length) d.setIn(viewPath('cardOrder', from), d.createNode(rest))
      else d.deleteIn(viewPath('cardOrder', from))
    })
  }

  const mapPoints = view.type === 'map' && view.coordinates
    ? visible.flatMap((g) => g.rows).flatMap((r) => {
        const at = parseCoords(r.values[normalize(view.coordinates!)])
        const icon = view.markerIcon ? display(r.values[normalize(view.markerIcon)]) : ''
        const color = view.markerColor ? display(r.values[normalize(view.markerColor)]) : ''
        return at ? [{ path: r.file.path, title: display(new FileRef(r.file)), at, icon: icon || undefined, color: color || undefined }] : []
      })
    : []

  const openPath = (path: string) => {
    if (isGithubSource) return void openUnityPreview(path)
    const id = vault.idByPath(path)
    if (id) openFile(id)
  }

  const cycleSort = (i: number) => {
    const current = view.sort?.[0]
    const raw = rawColumns[i]
    edit?.((d) => {
      if (current && normalize(current.property) === columns[i]) {
        if (current.direction === 'DESC') d.deleteIn(viewPath('sort'))
        else d.setIn(viewPath('sort'), d.createNode([{ property: raw, direction: 'DESC' }]))
      } else d.setIn(viewPath('sort'), d.createNode([{ property: raw, direction: 'ASC' }]))
    })
  }

  const setSummary = (i: number, name: string) =>
    edit?.((d) => {
      const existing = Object.keys(view.summaries ?? {}).find((k) => normalize(k) === columns[i])
      if (existing) d.deleteIn(viewPath('summaries', existing))
      if (name) d.setIn(viewPath('summaries', rawColumns[i]), name)
      const left = d.getIn(viewPath('summaries')) as { items?: unknown[] } | undefined
      if (left && !left.items?.length) d.deleteIn(viewPath('summaries'))
    })

  const kindOf = (key: string, value: unknown) => propertyType(key) ?? inferKind(key, value)
  const commitCell = (row: Row, column: string, input: string) => {
    setEditing(null)
    const id = vault.idByPath(row.file.path)
    if (!id) return
    const key = column.slice('note.'.length)
    const kind = kindOf(key, row.file.props[key])
    const t = input.trim()
    const value = kind === 'list' || kind === 'tags' ? parseInput(input, true)
      : kind === 'number' ? (t === '' || Number.isNaN(Number(t)) ? null : Number(t))
      : kind === 'date' || kind === 'datetime' || kind === 'text' ? t || null
      : parseInput(input, false)
    vault.setProperty(id, key, value)
  }

  const addView = (type: ViewType) => {
    setAdding(false)
    const taken = new Set(config.views.map((v) => v.name))
    let name = VIEW_NAMES[type]
    for (let n = 2; taken.has(name); n++) name = `${VIEW_NAMES[type]} ${n}`
    edit?.((d) => d.addIn(['views'], d.createNode({ type, name, order: rawColumns })))
    setChosen(config.views.length)
  }

  const templates = vault.templates()
  /** A note that lands in this view: optional template + folder and properties from its filters (and column/swimlane/date). */
  const newNote = (extra: Record<string, unknown> = {}, templateId?: string, opts: { name?: string; open?: boolean } = {}): string | null => {
    const { folder, props } = newNoteDefaults(config, view)
    let id: string
    if (opts.name) {
      const made = createNamed(vault, folder, opts.name)
      if ('error' in made) return (notify(made.error), null)
      id = made.id
    } else id = vault.newNote(folder ? `${folder}/` : '')
    const tplId =
      templateId === ''
        ? undefined
        : templateId ?? (view.template ? vault.idByPath(view.template) ?? templates.find((t) => t.path === view.template)?.id : undefined)
    if (tplId) {
      const path = vault.entry(id)?.path ?? ''
      const filled = fillTemplate(vault.text(tplId), displayName(path), vault.settings())
      const { noteText, body } = applyTemplateProperties('', filled)
      if (noteText || body) vault.replaceText(id, noteText + body)
    }
    const merged: Record<string, unknown> = { ...props, ...extra }
    if (Array.isArray(merged.tags)) {
      const fm = readFrontmatter(vault.text(id))
      const existing = fm ? parsePropsYaml(fm.yaml).tags : undefined
      const prev = Array.isArray(existing) ? existing.map(String) : typeof existing === 'string' && existing ? [existing] : []
      merged.tags = [...new Set([...prev, ...merged.tags.map(String)])]
    }
    for (const [k, v] of Object.entries(merged)) vault.setProperty(id, k, v)
    if (opts.open !== false) openFile(id)
    return id
  }
  const pickTemplateNewNote = (e: React.MouseEvent) =>
    showContextMenu(e, [
      ...templates.map((t) => ({ label: displayName(t.path), icon: FileCode2, run: () => newNote({}, t.id) })),
      { separator: true as const },
      { label: tx('Пустая заметка (без шаблона)'), icon: FilePlus, run: () => newNote({}, '') },
    ])

  const csv = () => {
    const cell = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    return [columns.map((c) => cell(columnLabel(config, c))).join(','), ...visible.flatMap((g) => g.rows.map((r) => columns.map((c) => cell(display(r.values[c]))).join(',')))].join('\n')
  }
  // BOM: Excel otherwise reads UTF-8 Cyrillic as mojibake
  const saveCsv = () => downloadBlob(new Blob(['﻿', csv()], { type: 'text/csv;charset=utf-8' }), `${view.name}.csv`)
  /** The view's rows as plain values for Unity export: numbers and booleans stay, lists of text, the rest as shown. */
  const exportTable = () => ({
    name: view.name,
    columns: columns.map((c) => c.replace(/^(note|formula|file)\./, '')),
    rows: visible.flatMap((g) => g.rows.map((r) => columns.map((c) => (c === 'file.name' ? display(new FileRef(r.file)) : plainValue(r.values[c]))))), // the name as the table shows it
  })
  const exportMenu = (e: React.MouseEvent) => {
    const t = exportTable()
    const copy = (text: string, what: string) => () => void navigator.clipboard.writeText(text).then(() => notify(tx('{0} скопирован', what), 'info'))
    const base = unityClassName(t)
    showContextMenu(e, [
      { label: tx('Скачать CSV'), icon: Download, run: saveCsv },
      { label: tx('Скачать JSON (Unity)'), run: () => downloadBlob(new Blob([toUnityJson(t)], { type: 'application/json' }), `${base}.json`) },
      { label: tx('Копировать JSON (Unity)'), run: copy(toUnityJson(t), 'JSON') },
      { label: tx('Копировать JSON-массив (Newtonsoft)'), run: copy(toUnityJson(t, { flat: true }), 'JSON') },
      { separator: true },
      { label: tx('Копировать C# (struct + ScriptableObject)'), run: copy(toCSharpWrapper(t), 'C#') },
      { label: tx('Скачать C#'), run: () => downloadBlob(new Blob([toCSharpWrapper(t)], { type: 'text/plain' }), `${base}.cs`) },
      ...(ghCfg && !vault.client.readOnly
        ? [
            { separator: true as const },
            {
              label: tx('Отправить PR в GitHub…'),
              run: () =>
                openBalancePrDialog({
                  suggestedPath: `${ghCfg.assetsRoot || 'Assets/_Project'}/Data/${base}.json`,
                  content: toUnityJson(t),
                  defaultTitle: tx('Обновить таблицу: {0}', view.name),
                }),
            },
          ]
        : []),
    ])
  }
  const copyCsv = () => {
    void navigator.clipboard.writeText(csv()).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  /** Values this property already has across the vault: the text editor offers them (a combobox; any value still goes). */
  const suggestions = (column: string) => {
    const k = column.slice(5)
    return [...new Set(files.flatMap((f) => { const v = f.props[k]; return Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)] }))].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })).slice(0, 200)
  }
  const cellOf = (row: Row, column: string) => {
    const key = `${row.file.path}\u0000${column}`
    const editable = !isGithubSource && !vault.client.readOnly && column.startsWith('note.') && row.file.path.endsWith('.md')
    const options = editable ? propertyOptions(config, column) : null
    if (options) {
      // properties.<k>.options: one click picks a value; a value outside the list still shows (and stays selectable)
      const raw = row.file.props[column.slice(5)]
      const current = raw == null ? '' : Array.isArray(raw) ? raw.join(', ') : String(raw)
      const id = vault.idByPath(row.file.path)
      return (
        <select className="base-cell-select" value={current} onChange={(e) => id && vault.setProperty(id, column.slice(5), e.target.value === '' ? null : parseInput(e.target.value, false))}>
          <option value="">—</option>
          {[...options, ...(current && !options.includes(current) ? [current] : [])].map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    }
    if (editing === key) {
      const raw = row.file.props[column.slice(5)]
      const kind = kindOf(column.slice(5), raw)
      const type = kind === 'number' ? 'number' : kind === 'date' ? 'date' : kind === 'datetime' ? 'datetime-local' : 'text'
      const text = Array.isArray(raw) ? raw.join(', ') : raw == null ? '' : String(raw)
      const listId = type === 'text' ? `base-sugg-${column}` : undefined
      return (
        <>
        {listId && (
          <datalist id={listId}>
            {suggestions(column).map((v) => <option key={v} value={v} />)}
          </datalist>
        )}
        <input
          className="base-cell-input"
          autoFocus
          list={listId}
          type={type}
          defaultValue={type === 'date' ? text.slice(0, 10) : type === 'datetime-local' ? text.replace(' ', 'T').slice(0, 16) : text}
          onBlur={(e) => commitCell(row, column, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setEditing(null)
          }}
        />
        </>
      )
    }
    const value = row.values[column]
    if (column === 'file.name' || column === 'file.basename') {
      return <a className="internal-link base-file" onClick={() => openPath(row.file.path)}>{column === 'file.name' ? display(new FileRef(row.file)) : display(value)}</a>
    }
    if (typeof value === 'boolean' && editable) {
      const id = vault.idByPath(row.file.path)
      return <input type="checkbox" checked={value} onChange={(e) => id && vault.setProperty(id, column.slice(5), e.target.checked)} />
    }
    return (
      <span className={editable ? 'base-editable' : undefined} onDoubleClick={editable ? () => setEditing(key) : undefined} title={editable ? tx('Двойной щелчок — изменить') : undefined}>
        <Value value={value} column={column} vault={vault} open={open} openPath={openPath} />
      </span>
    )
  }

  const cardBody = (r: Row) => (
    <>
      <a className="internal-link base-card-title" onClick={() => openPath(r.file.path)} dir="auto">{display(new FileRef(r.file))}</a>
      {columns.filter((c) => c !== 'file.name' && c !== 'file.basename').map((c) => (
        <div key={c} className="base-card-prop" dir="auto">
          <span className="muted">{columnLabel(config, c)}</span>
          {cellOf(r, c)}
        </div>
      ))}
    </>
  )

  const props = useMemo(() => [...new Set(files.flatMap((f) => Object.keys(f.props)))].sort((a, b) => a.localeCompare(b, 'ru')), [files])
  const available = [...FILE_COLUMNS, ...props, ...Object.keys(config.formulas ?? {}).map((f) => `formula.${f}`)]
  const label = (c: string) => columnLabel(config, normalize(c))
  const summaryKey = (i: number) => Object.entries(view.summaries ?? {}).find(([k]) => normalize(k) === columns[i])?.[1] ?? ''

  return (
    <div className={`base${embedded ? ' embedded' : ''}`}>
      <div className="base-bar">
        {!fixedView &&
          config.views.map((v, i) => (
            <button key={i} className={`base-tab${i === index ? ' active' : ''}`} onClick={() => setChosen(i)}>
              <Icon icon={VIEW_ICONS[v.type]} size={14} /> {v.name}
            </button>
          ))}
        {fixedView && <span className="base-title"><Icon icon={VIEW_ICONS[view.type]} size={14} /> {view.name}</span>}
        {edit && !fixedView && (
          <span className="base-add">
            <button className="icon-btn" title={tx("Добавить вид")} aria-label={tx("Добавить вид")} onClick={() => setAdding(!adding)}><Icon icon={Plus} size={14} /></button>
            {adding && (
              <span className="base-menu">
                {(Object.keys(VIEW_NAMES) as ViewType[]).map((t) => (
                  <button key={t} onClick={() => addView(t)}><Icon icon={VIEW_ICONS[t]} size={14} /> {VIEW_NAMES[t]}</button>
                ))}
              </span>
            )}
          </span>
        )}
        <span className="spacer" />
        <span className="base-count muted">{q ? tx("{0} из {1}", shown, result.total) : result.total} {plural(result.total)}</span>
        <input className="base-search" placeholder={tx("Найти…")} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="icon-btn" title={copied ? tx('Скопировано') : tx('Скопировать как CSV')} aria-label={tx("Скопировать как CSV")} onClick={copyCsv}><Icon icon={ClipboardCopy} size={15} /></button>
        <button className="icon-btn" title={tx('Экспорт: CSV, JSON и C# для Unity')} aria-label={tx('Экспорт: CSV, JSON и C# для Unity')} onClick={exportMenu}><Icon icon={Download} size={15} /></button>
        <button className="icon-btn" title={tx("Новая заметка")} aria-label={tx("Новая заметка")} onClick={() => newNote()}><Icon icon={FilePlus} size={15} /></button>
        {templates.length > 0 && (
          <button className="icon-btn" title={tx("Новая заметка по шаблону")} aria-label={tx("Новая заметка по шаблону")} onClick={pickTemplateNewNote}>
            <Icon icon={FileCode2} size={15} />
          </button>
        )}
        {edit && (
          <button className={`icon-btn${settings ? ' is-on' : ''}`} title={tx("Настроить вид")} aria-label={tx("Настроить вид")} onClick={() => setSettings(!settings)}><Icon icon={Settings2} size={15} /></button>
        )}
      </div>

      {(error || result.errors.length > 0) && (
        <div className="base-errors">
          {error && <div>{error}</div>}
          {result.errors.slice(0, 3).map((e) => <div key={e}>{e}</div>)}
        </div>
      )}

      {settings && edit && (
        <ViewSettings
          key={index}
          config={config}
          view={view}
          available={available}
          label={label}
          canDelete={config.views.length > 1}
          edit={edit}
          index={index}
          groupIds={allGroupIds}
          templates={templates}
          remove={() => {
            edit((d) => d.deleteIn(['views', index]))
            setChosen(0)
            setSettings(false)
          }}
        />
      )}

      {hidden.size > 0 && (
        <div className="base-hidden-note muted">
         {tx("Скрыто групп: ")}{hidden.size} {edit && <button className="base-link-btn" onClick={showHidden}>{tx("показать…")}</button>}
        </div>
      )}

      <div className="base-body">
        {view.type === 'table' && (
          <table className="base-table">
            <thead>
              <tr>
                {columns.map((c, i) => {
                  const s = view.sort?.[0]
                  const dir = s && normalize(s.property) === c ? s.direction ?? 'ASC' : null
                  return (
                    <th key={c} onClick={() => cycleSort(i)} title={edit ? tx('Сортировать') : undefined}>
                      {columnLabel(config, c)}
                      {dir && <Icon icon={dir === 'DESC' ? ArrowDown : ArrowUp} size={12} />}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((g) => (
                <Fragment key={groupId(g.key)}>
                  {grouped && (
                    <tr className="base-group">
                      <td colSpan={columns.length}>{groupHead(g.key, g.rows.length, true)}</td>
                    </tr>
                  )}
                  {!isFolded(g.key) &&
                    g.rows.map((r) => (
                      <tr key={r.file.path}>
                        {columns.map((c) => <td key={c} dir="auto">{cellOf(r, c)}</td>)}
                      </tr>
                    ))}
                  {g.summaries && !isFolded(g.key) && (
                    <tr className="base-group-summary">
                      {columns.map((c) => <td key={c}>{c in g.summaries! && <span className="base-summary-value">{display(g.summaries![c])}</span>}</td>)}
                    </tr>
                  )}
                </Fragment>
              ))}
              {!isGithubSource && !vault.client.readOnly && (
                <tr className="base-quick-row">
                  <td colSpan={columns.length}>
                    <QuickAdd create={(name, open) => newNote({}, undefined, { name, open }) !== null} />
                  </td>
                </tr>
              )}
            </tbody>
            {(edit || view.summaries) && (
              <tfoot>
                <tr>
                  {columns.map((c, i) => (
                    <td key={c}>
                      {edit ? (
                        <select className="base-summary" data-empty={!summaryKey(i) || undefined} value={summaryKey(i)} onChange={(e) => setSummary(i, e.target.value)} title={tx("Сводка по колонке")}>
                          <option value="">—</option>
                          {[...SUMMARIES, ...Object.keys(config.summaries ?? {})].map((s) => <option key={s} value={s}>{SUMMARY_LABELS[s] ?? s}</option>)}
                        </select>
                      ) : summaryKey(i) ? <span className="muted">{SUMMARY_LABELS[summaryKey(i)] ?? summaryKey(i)}</span> : null}
                      {c in result.summaries && <span className="base-summary-value"> {display(result.summaries[c])}</span>}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {view.type === 'cards' &&
          visible.map((g) => (
            <Fragment key={groupId(g.key)}>
              {grouped && <h4 className="base-group-title">{groupHead(g.key, g.rows.length, false)}</h4>}
              {!isFolded(g.key) && (
                <div className="base-cards">
                  {g.rows.map((r) => {
                    const cover = view.image ? imageUrl(r, view.image, vault) : null
                    return (
                      <div key={r.file.path} className="base-card">
                        {view.image && <div className="base-card-cover" style={cover ? { backgroundImage: `url("${cover}")` } : undefined} />}
                        {cardBody(r)}
                      </div>
                    )
                  })}
                </div>
              )}
            </Fragment>
          ))}

        {view.type === 'list' &&
          visible.map((g) => (
            <Fragment key={groupId(g.key)}>
              {grouped && <h4 className="base-group-title">{groupHead(g.key, g.rows.length, false)}</h4>}
              {!isFolded(g.key) && (
                <ul className="base-list">
                  {g.rows.map((r) => (
                    <li key={r.file.path} dir="auto">
                      <a className="internal-link" onClick={() => openPath(r.file.path)}>{display(new FileRef(r.file))}</a>
                      {columns.filter((c) => c !== 'file.name' && c !== 'file.basename').map((c) => (
                        <span key={c} className="base-list-prop" title={columnLabel(config, c)} dir="auto">{cellOf(r, c)}</span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </Fragment>
          ))}

        {view.type === 'kanban' &&
          (grouped ? (
            <Kanban
              columns={visible}
              cardOrder={view.cardOrder}
              head={(key) => <Value value={key} vault={vault} open={open} openPath={openPath} empty={tx("(пусто)")} />}
              card={cardBody}
              onMove={moveCard}
              onHide={edit ? (id) => setHidden([...hidden, id]) : undefined}
              onAddColumn={edit ? (name) => edit((d) => d.setIn(viewPath('groupOrder'), d.createNode([...new Set([...allGroupIds, name])]))) : undefined}
              collapsed={collapsed}
              onToggle={toggleCollapsed}
              onMoveColumn={edit ? (id, before) => {
                const next = allGroupIds.filter((g) => g !== id)
                next.splice(before == null ? next.length : Math.max(0, next.indexOf(before)), 0, id)
                edit((d) => d.setIn(viewPath('groupOrder'), d.createNode(next)))
              } : undefined}
              swimlanes={view.swimlaneBy ? splitSwimlanes(visible, view.swimlaneBy) : undefined}
              swimlaneHead={(key) => <Value value={key} vault={vault} open={open} openPath={openPath} empty={tx("(без дорожки)")} />}
              onNew={normalize(view.groupBy!.property).startsWith('note.') ? (key, sample, lane) => {
                const prop = normalize(view.groupBy!.property).slice('note.'.length)
                const extra: Record<string, unknown> = key === '' ? {} : { [prop]: sample ? sample.file.props[prop] : parseInput(key, false) }
                if (lane && lane.id !== '' && view.swimlaneBy && normalize(view.swimlaneBy).startsWith('note.')) {
                  const lProp = normalize(view.swimlaneBy).slice('note.'.length)
                  extra[lProp] = lane.sample ? lane.sample.file.props[lProp] : parseInput(lane.id, false)
                }
                newNote(extra)
              } : undefined}
            />
          ) : (
            <div className="base-empty muted">{tx("Выберите свойство для колонок: «Настроить вид» → «Группировка».")}</div>
          ))}

        {view.type === 'calendar' &&
          (view.dateProperty ? (
            <CalendarView
              rows={visible.flatMap((g) => g.rows)}
              dateProperty={view.dateProperty}
              columns={columns}
              openPath={openPath}
              onNew={
                normalize(view.dateProperty).startsWith('note.')
                  ? (date) => newNote({ [normalize(view.dateProperty!).slice('note.'.length)]: date })
                  : undefined
              }
              onReschedule={
                normalize(view.dateProperty).startsWith('note.')
                  ? (path, date) => {
                      const id = vault.idByPath(path)
                      if (id) vault.setProperty(id, normalize(view.dateProperty!).slice('note.'.length), date)
                    }
                  : undefined
              }
            />
          ) : (
            <div className="base-empty muted">{tx("Выберите свойство даты: «Настроить вид» → «Поле даты».")}</div>
          ))}

        {view.type === 'map' &&
          (view.coordinates ? (
            <>
              <BaseMap points={mapPoints} openPath={openPath} tiles={view.mapTiles} />
              {shown > 0 && mapPoints.length < shown && <div className="base-map-note muted">{tx("Без координат: ")}{shown - mapPoints.length}</div>}
            </>
          ) : (
            <div className="base-empty muted">{tx("Выберите свойство с координатами: «Настроить вид» → «Координаты».")}</div>
          ))}

        {shown === 0 && <div className="base-empty muted">{result.total ? tx('Ничего не найдено') : tx('Нет файлов, подходящих под фильтры')}</div>}
      </div>
    </div>
  )
}

const GH_URL_VAL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull|commit)\/([0-9a-f]{7,40}|\d+)(?:[#?].*)?$/i
const GH_SHORT_VAL = /^(gh|pr)\s*#(\d{1,7})$/i

function GhBadge({ repo, kind, id }: { repo: string; kind: GhItemKind; id: string }) {
  const info = getGhItemCached(repo, kind, id)
  const state = info?.state ?? 'pending'
  const prefix = kind === 'commit' ? '' : kind === 'pr' ? 'PR #' : '#'
  const shortId = kind === 'commit' ? id.slice(0, 7) : id
  const stateText = state === 'merged' ? tx('Merged') : state === 'closed' ? tx('Closed') : state === 'open' ? tx('Open') : state === 'commit' ? tx('Commit') : ''
  const url = info?.url ?? `https://github.com/${repo}/${kind === 'pr' ? 'pull' : kind === 'commit' ? 'commit' : 'issues'}/${id}`
  return (
    <a
      className="gh-badge"
      data-gh-state={state}
      href={url}
      title={info?.title ? (info.author ? `${info.title} (${info.author})` : info.title) : `${repo} ${prefix}${shortId}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void window.bedrock.openInBrowser(url)
      }}
    >
      {stateText ? `${prefix}${shortId} · ${stateText}` : `${prefix}${shortId}`}
    </a>
  )
}

function Value({ value, column, vault, open, openPath, empty = '' }: { value: unknown; column?: string; vault: Vault; open: (t: string) => void; openPath: (p: string) => void; empty?: string }) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return <span className="muted">{empty}</span>
  if (Array.isArray(value)) {
    return (
      <span className="base-chips">
        {value.map((v, i) => <span key={i} className="base-chip"><Value value={v} column={column} vault={vault} open={open} openPath={openPath} /></span>)}
      </span>
    )
  }
  if (value instanceof Rich) return <RichValue value={value} vault={vault} />
  if (value instanceof Duration) return <span className="base-num">{display(value)}</span>
  if (value instanceof Link) return <a className="internal-link" onClick={() => open(value.path.replace(/\.md$/, ''))}>{display(value)}</a>
  if (value instanceof FileRef) return <a className="internal-link" onClick={() => openPath(value.info.path)}>{display(value)}</a>
  if (typeof value === 'boolean') return <input type="checkbox" checked={value} readOnly disabled />
  const ghCfg = githubConfig(vault)
  if (typeof value === 'string') {
    const um = GH_URL_VAL.exec(value.trim())
    if (um) return <GhBadge repo={um[1]} kind={um[2].toLowerCase() === 'pull' ? 'pr' : um[2].toLowerCase() === 'commit' ? 'commit' : 'issue'} id={um[3]} />
    if (ghCfg) {
      const sm = GH_SHORT_VAL.exec(value.trim())
      if (sm) return <GhBadge repo={ghCfg.repo} kind={sm[1].toLowerCase() === 'pr' ? 'pr' : 'issue'} id={sm[2]} />
    }
  }
  if (ghCfg && column) {
    const propName = column.replace(/^note\./, '').toLowerCase()
    const rawStr = String(value).trim().replace(/^#/, '')
    if ((propName === 'issue' || propName === 'pr') && /^\d{1,7}$/.test(rawStr)) {
      return <GhBadge repo={ghCfg.repo} kind={propName === 'pr' ? 'pr' : 'issue'} id={rawStr} />
    }
    if (propName === 'commit' && /^[0-9a-f]{7,40}$/i.test(rawStr)) {
      return <GhBadge repo={ghCfg.repo} kind="commit" id={rawStr} />
    }
  }
  if (typeof value === 'string' && /^#[^\s#]+$/.test(value)) return <span className="tag">{value}</span>
  if (typeof value === 'string' && /^https?:\/\//.test(value)) return <a href={value} onClick={(e) => (e.preventDefault(), window.open(value))}>{value}</a>
  if (value instanceof DateValue || typeof value === 'number') return <span className="base-num">{display(value)}</span>
  return <>{display(value)}</>
}

/** image(), icon(), html(), bar() from a formula. */
function RichValue({ value, vault }: { value: Rich; vault: Vault }) {
  if (value.kind === 'bar') {
    const pct = Math.round(value.value * 100)
    return (
      <span className="base-progress" title={`${value.src} (${pct}%)`}>
        <span className="base-progress-track"><span className="base-progress-fill" style={{ width: `${pct}%` }} /></span>
        <span className="base-progress-label">{value.src}</span>
      </span>
    )
  }
  if (value.kind === 'icon') return <Icon icon={iconByName(value.src)} size={15} />
  if (value.kind === 'html') return <span className="base-html" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(value.src) }} />
  const src = /^(https?|data|blob):/.test(value.src) ? value.src : vaultImage(value.src, vault)
  return src ? <img className="base-image" src={src} alt="" loading="lazy" /> : <>{value.src}</>
}

/** Cards' cover: a note property or formula holding an image link, a vault path or a web address. */
function imageUrl(row: Row, property: string, vault: Vault): string | null {
  const key = normalize(property)
  const raw = key in row.values ? row.values[key] : row.file.props[key.slice(5)]
  let v = Array.isArray(raw) ? raw[0] : raw
  if (v instanceof Link) v = v.path
  else if (v instanceof FileRef) v = v.info.path
  else if (v instanceof Rich) v = v.src
  if (typeof v !== 'string') return null
  return /^https?:\/\//.test(v.trim()) ? v.trim() : vaultImage(v, vault)
}

/** [[image.png]], ![[image.png]] or a vault path -> the image's URL. */
function vaultImage(target: string, vault: Vault): string | null {
  const id = vault.resolve(target.trim().replace(/^!?\[\[([^\]|#]+).*\]\]$/, '$1'))
  const path = id ? vault.entry(id)?.path : undefined
  return path && mediaKind(path) === 'image' ? fileUrl(path) : null
}

function parseInput(s: string, asList: boolean): unknown {
  const t = s.trim()
  if (asList) return t ? t.split(',').map((x) => x.trim()).filter(Boolean) : null
  if (!t) return null
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if (t === 'true' || t === 'false') return t === 'true'
  return t
}

/** Folded groups: personal, kept per base and view on this computer. */
function useCollapsed(key: string): [Set<string>, (id: string) => void] {
  const [all, setAll] = useState<Record<string, string[]>>(() => JSON.parse(localStorage.getItem('bedrock.base.collapsed') ?? '{}'))
  const set = new Set(all[key] ?? [])
  const toggle = (id: string) => {
    if (!set.delete(id)) set.add(id)
    const next = { ...all, [key]: [...set] }
    if (!set.size) delete next[key]
    localStorage.setItem('bedrock.base.collapsed', JSON.stringify(next))
    setAll(next)
  }
  return [set, toggle]
}

const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? tx('файл') : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? tx('файла') : tx('файлов'))

type SettingsProps = {
  config: BaseConfig
  view: View
  available: string[]
  label: (column: string) => string
  canDelete: boolean
  edit: (mutate: (d: Document) => void) => void
  index: number
  /** The view's groups as shown (kanban columns), for ordering and hiding. */
  groupIds: string[]
  templates: { id: string; path: string }[]
  remove: () => void
}

/** The view's options, written back to the YAML. */
function ViewSettings({ config, view, available, label, canDelete, edit, index, groupIds, templates, remove }: SettingsProps) {
  const put = (d: Document, path: (string | number)[], value: unknown) =>
    value === undefined || value === '' ? d.deleteIn(['views', index, ...path]) : d.setIn(['views', index, ...path], d.createNode(value))
  const set = (path: (string | number)[], value: unknown) => edit((d) => put(d, path, value))
  const setFormula = (name: string, src: string | undefined) => edit((d) => (src === undefined ? d.deleteIn(['formulas', name]) : d.setIn(['formulas', name], src)))
  const order = view.order?.length ? view.order : ['file.name']
  const unused = available.filter((c) => !order.some((o) => normalize(o) === normalize(c)))
  const hiddenGroups = (view.hiddenGroups ?? []).map(String)
  const moveGroup = (i: number, to: number) => {
    const next = [...groupIds]
    ;[next[i], next[to]] = [next[to], next[i]]
    set(['groupOrder'], next)
  }
  const [newFormula, setNewFormula] = useState('')
  const [newSummary, setNewSummary] = useState('')
  const setSummaryFormula = (name: string, src: string | undefined) => edit((d) => (src === undefined ? d.deleteIn(['summaries', name]) : d.setIn(['summaries', name], src)))
  const options = (current?: string) => (
    <>
      {current && !available.some((a) => normalize(a) === normalize(current)) && <option value={current}>{current}</option>}
      {available.map((c) => <option key={c} value={c}>{label(c)}</option>)}
    </>
  )
  const move = (i: number, to: number) => {
    const next = [...order]
    ;[next[i], next[to]] = [next[to], next[i]]
    set(['order'], next)
  }

  return (
    <div className="base-settings">
      <div className="base-settings-row">
        <label>{tx("Название ")}<input defaultValue={view.name} onBlur={(e) => e.target.value.trim() && set(['name'], e.target.value.trim())} /></label>
        <label>{tx("Вид")}
          <select value={view.type} onChange={(e) => set(['type'], e.target.value)}>
            {(Object.keys(VIEW_NAMES) as ViewType[]).map((t) => <option key={t} value={t}>{VIEW_NAMES[t]}</option>)}
          </select>
        </label>
        <label>{tx("Не больше ")}<input type="number" min={1} placeholder={tx("все")} defaultValue={view.limit ?? ''} onBlur={(e) => set(['limit'], e.target.value ? Number(e.target.value) : undefined)} /></label>
        {view.type === 'cards' && (
          <label>{tx("Обложка")}
            <select value={view.image ?? ''} onChange={(e) => set(['image'], e.target.value || undefined)}>
              <option value="">{tx("нет")}</option>
              {available.filter((c) => !c.startsWith('file.')).map((c) => <option key={c} value={c}>{label(c)}</option>)}
            </select>
          </label>
        )}
        {templates.length > 0 && (
          <label>{tx("Шаблон")}
            <select value={view.template ?? ''} onChange={(e) => set(['template'], e.target.value || undefined)}>
              <option value="">{tx("без шаблона")}</option>
              {templates.map((t) => <option key={t.id} value={t.path}>{displayName(t.path)}</option>)}
            </select>
          </label>
        )}
      </div>

      <h4>{tx("Колонки")}</h4>
      <div className="base-columns">
        {order.map((c, i) => (
          <span key={c} className="base-column">
            <input
              className="base-column-name"
              defaultValue={label(c)}
              size={Math.max(4, label(c).length)}
              title={tx('Отображаемое имя колонки')}
              onBlur={(e) => {
                const name = e.target.value.trim()
                if (name === label(c)) return
                const key = c.replace(/^note\./, '')
                edit((d) => (name ? d.setIn(['properties', key, 'displayName'], name) : d.deleteIn(['properties', key, 'displayName'])))
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            <button className="icon-btn" disabled={i === 0} title={tx("Левее")} aria-label={tx("Левее")} onClick={() => move(i, i - 1)}><Icon icon={ArrowUp} size={12} /></button>
            <button className="icon-btn" disabled={order.length < 2} title={tx("Убрать")} aria-label={tx("Убрать")} onClick={() => set(['order'], order.filter((_, j) => j !== i))}><Icon icon={X} size={12} /></button>
          </span>
        ))}
        <select value="" onChange={(e) => e.target.value && set(['order'], [...order, e.target.value])}>
          <option value="">{tx("+ колонка")}</option>
          {unused.map((c) => <option key={c} value={c}>{label(c)}</option>)}
        </select>
      </div>

      <h4>{tx("Сортировка")}</h4>
      {(view.sort ?? []).map((s, i) => (
        <div key={i} className="base-settings-row">
          <select value={s.property} onChange={(e) => set(['sort', i, 'property'], e.target.value)}>{options(s.property)}</select>
          <select value={s.direction ?? 'ASC'} onChange={(e) => set(['sort', i, 'direction'], e.target.value)}>
            <option value="ASC">{tx("по возрастанию")}</option>
            <option value="DESC">{tx("по убыванию")}</option>
          </select>
          <button className="icon-btn" title={tx("Убрать")} aria-label={tx("Убрать")} onClick={() => set(['sort'], (view.sort ?? []).filter((_, j) => j !== i))}><Icon icon={X} size={13} /></button>
        </div>
      ))}
      <button className="base-link-btn" onClick={() => set(['sort'], [...(view.sort ?? []), { property: 'file.name', direction: 'ASC' }])}>{tx("+ Добавить сортировку")}</button>

      <h4>{tx("Группировка")}</h4>
      <div className="base-settings-row">
        <select value={view.groupBy?.property ?? ''} onChange={(e) => set(['groupBy'], e.target.value ? { property: e.target.value, direction: view.groupBy?.direction ?? 'ASC' } : undefined)}>
          <option value="">{tx("без группировки")}</option>
          {options(view.groupBy?.property)}
        </select>
        {view.groupBy?.property && (
          <select value={view.groupBy.direction ?? 'ASC'} onChange={(e) => set(['groupBy', 'direction'], e.target.value)}>
            <option value="ASC">{tx("по возрастанию")}</option>
            <option value="DESC">{tx("по убыванию")}</option>
          </select>
        )}
      </div>

      {view.groupBy?.property && groupIds.length > 0 && (
        <div className="base-group-order">
          {groupIds.map((g, i) => {
            const off = hiddenGroups.includes(g)
            return (
              <span key={g} className={`base-column${off ? ' is-off' : ''}`}>
                <span dir="auto">{g || tx('(пусто)')}</span>
                <button className="icon-btn" disabled={i === 0} title={tx("Раньше")} aria-label={tx("Раньше")} onClick={() => moveGroup(i, i - 1)}><Icon icon={ArrowUp} size={12} /></button>
                <button className="icon-btn" title={off ? tx('Показать группу') : tx('Скрыть группу')} aria-label={off ? tx('Показать группу') : tx('Скрыть группу')} onClick={() => set(['hiddenGroups'], off ? hiddenGroups.filter((h) => h !== g) : [...hiddenGroups, g])}>
                  <Icon icon={off ? EyeOff : Eye} size={12} />
                </button>
              </span>
            )
          })}
          {view.groupOrder?.length ? <button className="base-link-btn" onClick={() => set(['groupOrder'], undefined)}>{tx("Сбросить порядок")}</button> : null}
        </div>
      )}

      {view.type === 'kanban' && (
        <>
          <h4>{tx("Дорожки (Swimlanes)")}</h4>
          <div className="base-settings-row">
            <select value={view.swimlaneBy ?? ''} onChange={(e) => set(['swimlaneBy'], e.target.value || undefined)}>
              <option value="">{tx("без дорожек")}</option>
              {options(view.swimlaneBy)}
            </select>
          </div>
        </>
      )}

      {view.type === 'calendar' && (
        <>
          <h4>{tx("Поле даты")}</h4>
          <div className="base-settings-row">
            <select value={view.dateProperty ?? ''} onChange={(e) => set(['dateProperty'], e.target.value || undefined)}>
              <option value="">{tx("выберите свойство")}</option>
              {options(view.dateProperty)}
            </select>
          </div>
        </>
      )}

      {view.type === 'map' && (
        <>
          <h4>{tx("Координаты")}</h4>
          <div className="base-settings-row">
            <select value={view.coordinates ?? ''} onChange={(e) => set(['coordinates'], e.target.value || undefined)}>
              <option value="">{tx("выберите свойство")}</option>
              {available.filter((c) => !c.startsWith('file.')).map((c) => <option key={c} value={c}>{label(c)}</option>)}
            </select>
            <span className="muted">{tx("[широта, долгота] или «55.75, 37.62»")}</span>
          </div>
          <div className="base-settings-row">
            <label>{tx("Иконка маркера")}
              <select value={view.markerIcon ?? ''} onChange={(e) => set(['markerIcon'], e.target.value || undefined)}>
                <option value="">{tx("нет")}</option>
                {available.filter((c) => !c.startsWith('file.')).map((c) => <option key={c} value={c}>{label(c)}</option>)}
              </select>
            </label>
            <label>{tx("Цвет маркера")}
              <select value={view.markerColor ?? ''} onChange={(e) => set(['markerColor'], e.target.value || undefined)}>
                <option value="">{tx("акцентный")}</option>
                {available.filter((c) => !c.startsWith('file.')).map((c) => <option key={c} value={c}>{label(c)}</option>)}
              </select>
            </label>
            <label>{tx("Подложка")}
              <input
                list="base-map-tiles"
                placeholder={tx("OpenStreetMap")}
                defaultValue={view.mapTiles ?? ''}
                onBlur={(e) => set(['mapTiles'], e.target.value.trim() || undefined)}
              />
              <datalist id="base-map-tiles"><option value="dark" /><option value="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png" /></datalist>
            </label>
          </div>
        </>
      )}

      <h4>{tx("Фильтры вида")}</h4>
      <FilterEditor value={view.filters} onChange={(f) => set(['filters'], f)} available={available} label={label} />

      <h4>{tx("Фильтры (общие для всех видов)")}</h4>
      <FilterEditor value={config.filters} onChange={(f) => edit((d) => (f === undefined ? d.deleteIn(['filters']) : d.setIn(['filters'], d.createNode(f))))} available={available} label={label} />

      <h4>{tx("Формулы (общие для всех видов)")}</h4>
      {Object.entries(config.formulas ?? {}).map(([name, src]) => (
        <div key={`${name}-${src}`} className="base-settings-row">
          <code>formula.{name}</code>
          <input className="base-expr" defaultValue={String(src)} onBlur={(e) => e.target.value.trim() && setFormula(name, e.target.value.trim())} />
          <button className="icon-btn" title={tx("Удалить формулу")} aria-label={tx("Удалить формулу")} onClick={() => setFormula(name, undefined)}><Icon icon={X} size={13} /></button>
        </div>
      ))}
      <div className="base-settings-row">
        <input placeholder={tx("имя_формулы")} value={newFormula} onChange={(e) => setNewFormula(e.target.value.replace(/[^\p{L}\p{N}_]/gu, ''))} />
        <button className="base-link-btn" disabled={!newFormula} onClick={() => {
          edit((d) => {
            d.setIn(['formulas', newFormula], '""')
            put(d, ['order'], [...order, `formula.${newFormula}`])
          })
          setNewFormula('')
        }}>{tx("+ Добавить формулу")}</button>
      </div>

      <h4>{tx("Свои сводки (общие для всех видов)")}</h4>
      {Object.entries(config.summaries ?? {}).map(([name, src]) => (
        <div key={`${name}-${src}`} className="base-settings-row">
          <code>{name}</code>
          <input className="base-expr" defaultValue={String(src)} title={tx("values — значения колонки")} onBlur={(e) => e.target.value.trim() && setSummaryFormula(name, e.target.value.trim())} />
          <button className="icon-btn" title={tx("Удалить сводку")} aria-label={tx("Удалить сводку")} onClick={() => setSummaryFormula(name, undefined)}><Icon icon={X} size={13} /></button>
        </div>
      ))}
      <div className="base-settings-row">
        <input placeholder={tx("Имя сводки")} value={newSummary} onChange={(e) => setNewSummary(e.target.value)} />
        <button className="base-link-btn" disabled={!newSummary.trim() || SUMMARIES.includes(newSummary.trim() as never)} onClick={() => {
          setSummaryFormula(newSummary.trim(), 'values.length')
          setNewSummary('')
        }}>{tx("+ Добавить сводку")}</button>
      </div>

      {canDelete && (
        <button
          className="base-delete"
          onClick={() =>
            void confirmDialog({
              title: tx('Удалить вид?'),
              message: tx("Удалить вид «{0}»?", view.name),
              confirmLabel: tx('Удалить'),
              danger: true,
            }).then((ok) => ok && remove())
          }
        >
          <Icon icon={Trash2} size={14} />{tx(" Удалить вид")}
        </button>
      )}
    </div>
  )
}

/** "+ New record…" under a table: Enter makes a note with that name and keeps the focus here for the next one; Shift+Enter also opens it. */
function QuickAdd({ create }: { create: (name: string, open: boolean) => boolean }) {
  const [name, setName] = useState('')
  return (
    <input
      className="base-quick-input"
      placeholder={tx('+ Новая запись… (Enter — добавить, Shift+Enter — добавить и открыть)')}
      value={name}
      onChange={(e) => setName(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setName('')
        if (e.key !== 'Enter' || !name.trim() || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (create(name.trim(), e.shiftKey)) setName('')
      }}
    />
  )
}

/** A note named `name` in `folder`: unsafe characters replaced, "name 2", "name 3"… when taken. */
function createNamed(vault: Vault, folder: string, name: string): { id: string } | { error: string } {
  const base = safeNoteName(name)
  if (!base) return { error: tx('Пустое имя') }
  const dir = folder ? `${folder}/` : ''
  for (let n = 1; n < 1000; n++) {
    const path = `${dir}${n === 1 ? base : `${base} ${n}`}.md`
    if (!vault.idByPath(path)) return vault.createAt(path, '')
  }
  return { error: tx('Не удалось подобрать свободное имя') }
}

/** For export: numbers, booleans and text as they are, lists as text lists, links / dates / bars as shown. */
function plainValue(v: unknown): unknown {
  if (v == null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v ?? null
  if (Array.isArray(v)) return v.map((x) => display(x))
  return display(v)
}
