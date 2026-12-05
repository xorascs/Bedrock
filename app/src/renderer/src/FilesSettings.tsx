// "Files and links" section of the vault settings dialog (shared by the whole team).
import { useState } from 'react'
import type { Vault, VaultSettings } from './vault'
import { tx } from './i18n.ts'

type Key = keyof VaultSettings

export function FilesSettingsSection({ vault }: { vault: Vault }) {
  const s = vault.settings()
  const [rebuilding, setRebuilding] = useState(false)
  const select = (key: Key, label: string, options: [string, string][]) => (
    <label className="setting">
      <span>{label}</span>
      <select value={s[key]} onChange={(e) => vault.setSetting(key, e.target.value)}>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  )
  const text = (key: Key, label: string, placeholder?: string) => (
    <label className="setting">
      <span>{label}</span>
      <input key={s[key]} defaultValue={s[key]} placeholder={placeholder} onBlur={(e) => vault.setSetting(key, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </label>
  )
  const toggle = (key: Key, label: string, hint: string) => (
    <label className="setting">
      <span>
        {label}
        <small className="muted">{hint}</small>
      </span>
      <input type="checkbox" checked={!!s[key]} onChange={(e) => vault.setSetting(key, e.target.checked ? '1' : '')} />
    </label>
  )
  return (
    <>
      <h3>{tx("Файлы и ссылки")}</h3>
      {select('newNoteLocation', tx('Где создавать новые заметки'), [
        ['root', tx('В корне хранилища')],
        ['current', tx('В папке текущего файла')],
        ['folder', tx('В указанной папке')],
      ])}
      {s.newNoteLocation === 'folder' && text('newNoteFolder', tx('Папка для новых заметок'), tx('Входящие'))}
      <label className="setting">
        <span>{tx("Шаблон новой заметки")}</span>
        <select value={s.newNoteTemplate} onChange={(e) => vault.setSetting('newNoteTemplate', e.target.value)}>
          <option value="">{tx("Без шаблона")}</option>
          {vault.templates().map((t) => <option key={t.id} value={t.path}>{t.path.replace(/\.md$/, '')}</option>)}
        </select>
      </label>
      {select('attachmentLocation', tx('Куда сохранять вложения'), [
        ['root', tx('В корне хранилища')],
        ['folder', tx('В указанной папке')],
        ['current', tx('В папке текущего файла')],
        ['subfolder', tx('В подпапке рядом с текущим файлом')],
      ])}
      {s.attachmentLocation === 'folder' && text('attachmentFolder', tx('Папка для вложений'), tx('(корень)'))}
      {s.attachmentLocation === 'subfolder' && text('attachmentSubfolder', tx('Имя подпапки'))}
      {select('linkFormat', tx('Формат новых ссылок'), [
        ['shortest', tx('Кратчайший путь')],
        ['relative', tx('Относительно текущего файла')],
        ['absolute', tx('Полный путь в хранилище')],
      ])}
      {toggle('useWikilinks', tx('Ссылки [[wikilinks]]'), tx('Иначе — [текст](путь.md)'))}
      {toggle('showAllFiles', tx('Показывать файлы всех типов'), tx('Остальные открываются в программе по умолчанию'))}
      <label className="setting setting-column">
        <span>
          {tx("Исключённые файлы")}
          <small className="muted">{tx("По строке: начало пути (Архив/), маска (*.pdf, Старое/**) или /регулярка/. Не попадают в поиск, граф и подсказки ссылок.")}</small>
        </span>
        <textarea key={s.excludedFiles} rows={3} defaultValue={s.excludedFiles} onBlur={(e) => vault.setSetting('excludedFiles', e.target.value)} />
      </label>
      <label className="setting">
        <span>
          {tx("Перестроить кэш хранилища")}
          <small className="muted">{tx("Перечитать все файлы с диска и проверить вложения")}</small>
        </span>
        <button disabled={rebuilding} onClick={() => (setRebuilding(true), void vault.rebuild().finally(() => setRebuilding(false)))}>
          {rebuilding ? tx('Идёт…') : tx('Перестроить')}
        </button>
      </label>
    </>
  )
}
