// Bulk Tag & Property Wrangler modal: add/remove tags, set/replace property values across the vault, a folder, a tag, or selected notes.
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide'
import { Icon } from './Icon'
import { useBackHandler } from './mobile'
import { notify } from './notice'
import { addTag, bulkSetProperty, deleteTag, parseWranglerValue, replacePropertyValue } from './vaultRefactor'
import type { Vault } from './vault'
import { tx } from './i18n.ts'

export type WranglerAction = 'add-tag' | 'delete-tag' | 'set-prop' | 'replace-prop'

export type WranglerInitial = {
  action?: WranglerAction
  tag?: string
  prop?: string
  folder?: string
  noteIds?: string[]
}

const VALID_TAG = /^(?!.*\/\/)[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*$/u

export function WranglerModal({ vault, initial, onClose }: { vault: Vault; initial?: WranglerInitial; onClose: () => void }) {
  const [action, setAction] = useState<WranglerAction>(initial?.action ?? 'add-tag')
  const [scope, setScope] = useState<'all' | 'folder' | 'tag' | 'selected'>(
    initial?.noteIds?.length ? 'selected' : initial?.folder ? 'folder' : 'all',
  )
  const [folder, setFolder] = useState(initial?.folder ?? '')
  const [filterTag, setFilterTag] = useState('')
  const [tag, setTag] = useState(initial?.tag ?? '')
  const [prop, setProp] = useState(initial?.prop ?? '')
  const [fromVal, setFromVal] = useState('')
  const [val, setVal] = useState('')
  const [onlyMissing, setOnlyMissing] = useState(false)
  const [asList, setAsList] = useState(false)

  useBackHandler(true, () => (onClose(), true))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const notes = useMemo(() => {
    const all = vault.notesWithText().filter((n) => !vault.isExcluded(n.path))
    if (scope === 'selected' && initial?.noteIds?.length) {
      const set = new Set(initial.noteIds)
      return all.filter((n) => set.has(n.id))
    }
    if (scope === 'folder') {
      const f = folder.trim().replace(/^\/+|\/+$/g, '')
      return f ? all.filter((n) => n.path.startsWith(`${f}/`)) : all
    }
    if (scope === 'tag') {
      const t = filterTag.trim().replace(/^#/, '').toLowerCase()
      return t ? all.filter((n) => n.tags.some((x) => x.toLowerCase() === t || x.toLowerCase().startsWith(`${t}/`))) : all
    }
    return all
  }, [vault, vault.version, scope, folder, filterTag, initial?.noteIds]) // eslint-disable-line react-hooks/exhaustive-deps

  const transform = useMemo(() => {
    if (action === 'add-tag' || action === 'delete-tag') {
      const clean = tag.trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '')
      if (!clean || !VALID_TAG.test(clean)) return null
      return action === 'add-tag' ? (t: string) => addTag(t, clean) : (t: string) => deleteTag(t, clean)
    }
    const key = prop.trim()
    if (!key || /[:#\n]/.test(key)) return null
    if (action === 'set-prop') {
      const parsed = parseWranglerValue(val, asList)
      return (t: string) => bulkSetProperty(t, key, parsed, onlyMissing ? 'missing' : 'overwrite')
    }
    if (!fromVal.trim()) return null
    const parsed = parseWranglerValue(val, false)
    return (t: string) => replacePropertyValue(t, key, fromVal.trim(), parsed)
  }, [action, tag, prop, fromVal, val, onlyMissing, asList])

  const affected = useMemo(() => {
    if (!transform) return []
    const out: { id: string; next: string }[] = []
    for (const n of notes) {
      const next = transform(n.text)
      if (next !== n.text) out.push({ id: n.id, next })
    }
    return out
  }, [notes, transform])

  const apply = () => {
    if (!affected.length) return
    for (const { id, next } of affected) vault.replaceText(id, next)
    notify(tx('Обновлено заметок: {0}', affected.length), 'info')
    onClose()
  }

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wrangler-modal">
        <div className="modal-head">
          <h2>{tx('Массовые правки тегов и свойств')}</h2>
          <button onClick={onClose} title={tx('Закрыть')} aria-label={tx('Закрыть')}><Icon icon={X} /></button>
        </div>
        <div className="wrangler-body">
          <label className="field">
            {tx('Действие')}
            <select value={action} onChange={(e) => setAction(e.target.value as WranglerAction)}>
              <option value="add-tag">{tx('Добавить тег')}</option>
              <option value="delete-tag">{tx('Удалить тег')}</option>
              <option value="set-prop">{tx('Установить свойство')}</option>
              <option value="replace-prop">{tx('Заменить значение свойства')}</option>
            </select>
          </label>

          <label className="field">
            {tx('Область')}
            <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="all">{tx('Всё хранилище')}</option>
              {initial?.noteIds?.length ? <option value="selected">{tx('Выбранные заметки ({0})', initial.noteIds.length)}</option> : null}
              <option value="folder">{tx('Папка')}</option>
              <option value="tag">{tx('Заметки с тегом')}</option>
            </select>
          </label>

          {scope === 'folder' && (
            <label className="field">
              {tx('Путь папки')}
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Projects/2026" />
            </label>
          )}
          {scope === 'tag' && (
            <label className="field">
              {tx('Фильтр по тегу')}
              <input value={filterTag} onChange={(e) => setFilterTag(e.target.value)} placeholder="#work" />
            </label>
          )}

          {(action === 'add-tag' || action === 'delete-tag') && (
            <label className="field">
              {tx('Тег')}
              <input autoFocus value={tag} onChange={(e) => setTag(e.target.value)} placeholder="project/active" onKeyDown={(e) => e.key === 'Enter' && apply()} />
            </label>
          )}

          {(action === 'set-prop' || action === 'replace-prop') && (
            <label className="field">
              {tx('Имя свойства')}
              <input autoFocus value={prop} onChange={(e) => setProp(e.target.value)} placeholder="status" />
            </label>
          )}

          {action === 'replace-prop' && (
            <label className="field">
              {tx('Старое значение')}
              <input value={fromVal} onChange={(e) => setFromVal(e.target.value)} placeholder="draft" />
            </label>
          )}

          {(action === 'set-prop' || action === 'replace-prop') && (
            <label className="field">
              {action === 'replace-prop' ? tx('Новое значение (пусто — удалить)') : tx('Значение (пусто — удалить свойство)')}
              <input value={val} onChange={(e) => setVal(e.target.value)} placeholder={action === 'replace-prop' ? 'published' : 'active'} onKeyDown={(e) => e.key === 'Enter' && apply()} />
            </label>
          )}

          {action === 'set-prop' && (
            <div className="wrangler-opts">
              <label className="setting">
                <span>{tx('Только если свойства нет или оно пустое')}</span>
                <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
              </label>
              <label className="setting">
                <span>{tx('Записать как список (через запятую)')}</span>
                <input type="checkbox" checked={asList} onChange={(e) => setAsList(e.target.checked)} />
              </label>
            </div>
          )}

          <div className="muted wrangler-preview">
            {tx('В области: {0} · Изменится заметок: {1}', notes.length, affected.length)}
          </div>
          <div className="choice-row">
            <button className="btn-primary" disabled={!affected.length} onClick={apply}>{tx('Применить')}</button>
            <button onClick={onClose}>{tx('Отмена')}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
