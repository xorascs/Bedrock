// Note composer: merge notes (into another, a new one, or N notes at once) and extract the selection into a note.
// Settings (template, what replaces extracted text) are shared by the team in the vault's meta map 'composer'.
import { useState, type ReactNode } from 'react'
import { X } from 'lucide'
import type { AppCtx, Command } from './appContext'
import { Icon } from './Icon'
import { displayName, relink, resolveLink } from './links'
import { type ExtractMode, mergeInto } from './composerLogic'
import { Palette } from './Palette'
import { notify } from './notice'
import type { Vault } from './vault'
import './views.css'
import { tx } from './i18n.ts'

type ComposerSettings = { template: string; extract: ExtractMode }

export function composerSettings(vault: Vault): ComposerSettings {
  const m = vault.meta.getMap<string>('composer')
  const extract = m.get('extract') as ExtractMode | undefined
  return { template: m.get('template') ?? '', extract: extract === 'embed' || extract === 'none' ? extract : 'link' }
}

/** How a wikilink names `id` now: its name, or its path when another file has the same name. */
function linkName(vault: Vault, id: string): string {
  const path = vault.entry(id)!.path
  const name = displayName(path)
  const taken = vault.allFiles().some((f) => f.id !== id && displayName(f.path).toLowerCase() === name.toLowerCase())
  return taken ? path.replace(/\.md$/, '') : name
}

/** Merges the notes `sourceIds` into `targetId` (in order), points their links at the target and deletes them (to the trash). */
export function mergeNotes(vault: Vault, sourceIds: string[], targetId: string, where: 'append' | 'prepend' = 'append') {
  const targetPath = vault.entry(targetId)?.path
  if (!targetPath) return
  const { template } = composerSettings(vault)
  const sources = sourceIds.filter((id) => id !== targetId && vault.entry(id))
  let text = vault.text(targetId)
  for (const id of where === 'prepend' ? [...sources].reverse() : sources) {
    text = mergeInto(text, vault.text(id), where, template, { fromTitle: displayName(vault.entry(id)!.path), newTitle: displayName(targetPath) })
  }
  vault.replaceText(targetId, text)
  const files = vault.allFiles()
  const target = linkName(vault, targetId)
  for (const id of sources) {
    for (const n of vault.list()) {
      const before = vault.text(n.id)
      const after = relink(before, (t) => resolveLink(t, files)?.id === id, target, targetPath)
      if (after !== before) vault.replaceText(n.id, after)
    }
    vault.remove(id)
  }
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
const safeName = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim()

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-head">
          <h2>{title}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

function NameDialog({ title, initial, onDone, onClose }: { title: string; initial: string; onDone: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial)
  const submit = () => {
    if (!safeName(name)) return
    onClose()
    onDone(safeName(name))
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <label className="field">
        {tx("Имя заметки")}
        <input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </label>
      <div className="choice-row">
        <button className="btn-primary" onClick={submit}>{tx("Создать")}</button>
        <button onClick={onClose}>{tx("Отмена")}</button>
      </div>
    </Dialog>
  )
}

function SettingsDialog({ vault, onClose }: { vault: Vault; onClose: () => void }) {
  const [s, setS] = useState(() => composerSettings(vault))
  const save = () => {
    const m = vault.meta.getMap<string>('composer')
    vault.meta.transact(() => {
      m.set('template', s.template)
      m.set('extract', s.extract)
    })
    onClose()
  }
  return (
    <Dialog title={tx("Объединение заметок")} onClose={onClose}>
      <label className="field">
        {tx("Шаблон для объединённого и извлечённого текста")}
        <textarea value={s.template} placeholder="{{content}}" onChange={(e) => setS({ ...s, template: e.target.value })} />
      </label>
      <p className="modal-note muted">{tx("Переменные: ")}{'{{content}}'}{tx(" — текст, ")}{'{{fromTitle}}'}{tx(" — откуда, ")}{'{{newTitle}}'}{tx(" — куда. Пусто — текст как есть. Настройка общая для команды.")}</p>
      <label className="field">
        {tx("На месте извлечённого текста оставить")}
        <select value={s.extract} onChange={(e) => setS({ ...s, extract: e.target.value as ExtractMode })}>
          <option value="link">{tx("ссылку [[…]]")}</option>
          <option value="embed">{tx("встраивание ![[…]]")}</option>
          <option value="none">{tx("ничего")}</option>
        </select>
      </label>
      <div className="choice-row">
        <button className="btn-primary" onClick={save}>{tx("Сохранить")}</button>
        <button onClick={onClose}>{tx("Отмена")}</button>
      </div>
    </Dialog>
  )
}

/** Picks a target note for `sourceIds` and merges them into it (or into a new note typed with Shift+Enter). */
export function pickMergeTarget(ctx: AppCtx, sourceIds: string[]) {
  const { vault } = ctx
  const first = vault.entry(sourceIds[0])
  if (!first) return
  const merge = (targetId: string, where: 'append' | 'prepend') => {
    mergeNotes(vault, sourceIds, targetId, where)
    ctx.openNote(targetId)
  }
  ctx.showModal((close) => (
    <Palette
      placeholder={sourceIds.length > 1 ? tx("Объединить {0} заметок с…", sourceIds.length) : tx("Объединить «{0}» с…", displayName(first.path))}
      items={vault.list().filter((n) => !sourceIds.includes(n.id)).map((n) => ({ id: n.id, label: displayName(n.path), detail: n.path.includes('/') ? n.path.replace(/\.md$/, '') : undefined }))}
      onClose={close}
      onCreate={(name) => {
        const id = vault.resolve(folderOf(first.path) + safeName(name), true)
        if (!id) return void notify(tx('Не удалось создать заметку с таким именем'))
        merge(id, 'append')
      }}
      onPick={(item) =>
        ctx.showModal((closeChoice) => (
          <Dialog title={tx("Объединить с «{0}»", item.label)} onClose={closeChoice}>
            <p className="modal-note muted">{tx("Исходные заметки уйдут в корзину, ссылки на них будут вести на «")}{item.label}».</p>
            <div className="choice-row">
              <button className="btn-primary" autoFocus onClick={() => (closeChoice(), merge(item.id, 'append'))}>{tx("Добавить в конец")}</button>
              <button onClick={() => (closeChoice(), merge(item.id, 'prepend'))}>{tx("Добавить в начало")}</button>
              <button onClick={closeChoice}>{tx("Отмена")}</button>
            </div>
          </Dialog>
        ))
      }
    />
  ))
}

function extract(ctx: AppCtx) {
  const { vault } = ctx
  const view = ctx.activeEditor()
  const source = ctx.activeFile
  const sel = view?.state.selection.main
  if (!view || !source || !sel || sel.empty) return void notify(tx('Выделите текст в заметке'))
  const firstLine = view.state.sliceDoc(sel.from, sel.to).trim().split('\n')[0].replace(/^#+\s*/, '')
  ctx.showModal((close) => (
    <NameDialog
      title={tx("Извлечь выделенное в новую заметку")}
      initial={safeName(firstLine).slice(0, 60)}
      onClose={close}
      onDone={(name) => {
        const range = view.state.selection.main // mapped through edits made while the dialog was open
        const text = view.state.sliceDoc(range.from, range.to)
        const path = folderOf(source.path) + name
        const id = vault.resolve(path) ?? vault.resolve(path, true)
        if (!id) return void notify(tx('Не удалось создать заметку с таким именем'))
        const s = composerSettings(vault)
        const targetPath = vault.entry(id)!.path
        vault.replaceText(id, mergeInto(vault.text(id), text, 'append', s.template, { fromTitle: displayName(source.path), newTitle: displayName(targetPath) }))
        const link = vault.linkTo(targetPath, source.path)
        const replacement = s.extract === 'link' ? link : s.extract === 'embed' ? `!${link}` : ''
        view.dispatch({ changes: { from: range.from, to: range.to, insert: replacement } })
      }}
    />
  ))
}

export function composerCommands(ctx: AppCtx): Command[] {
  const note = ctx.activeFile?.path.endsWith('.md') ? ctx.activeFile : undefined
  return [
    ...(note
      ? [
          { id: 'composer-merge', label: tx('Объединить текущую заметку с файлом…'), run: () => pickMergeTarget(ctx, [note.id]) },
          { id: 'composer-extract', label: tx('Извлечь выделенное в новую заметку…'), run: () => extract(ctx) },
        ]
      : []),
    { id: 'composer-settings', label: tx('Объединение заметок: шаблон и настройки'), run: () => ctx.showModal((close) => <SettingsDialog vault={ctx.vault} onClose={close} />) },
  ]
}
