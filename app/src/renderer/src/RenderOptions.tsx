import { useEffect, useState } from 'react'
import { formatDate } from './bases/expr'
import { type NoteTitleSource, type PropertiesMode, onRenderChange, renderSettings, setRenderSetting } from './renderSettings'
import { tx } from './i18n.ts'

const DATE_PRESETS = ['', 'YYYY-MM-DD', 'DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY']

/** Personal settings for how notes render: a section for the settings modal. */
export function RenderSettingsSection() {
  const [s, setS] = useState(renderSettings)
  const [customMode, setCustomMode] = useState(() => !DATE_PRESETS.includes(renderSettings().dateFormat))
  useEffect(() => onRenderChange(() => setS(renderSettings())), [])
  const presetVal = customMode ? '__custom__' : DATE_PRESETS.includes(s.dateFormat) ? s.dateFormat : '__custom__'
  const preview = s.dateFormat.trim() ? formatDate(new Date(), s.dateFormat.trim()) : ''
  return (
    <>
      <label className="setting">
        <span>{tx("Свойства в заметке")}</span>
        <select value={s.propertiesMode} onChange={(e) => setRenderSetting('propertiesMode', e.target.value as PropertiesMode)}>
          <option value="visible">{tx("Показывать")}</option>
          <option value="hidden">{tx("Скрывать")}</option>
          <option value="source">{tx("Как исходный YAML")}</option>
        </select>
      </label>
      <label className="setting">
        <span>
          {tx('Формат дат в свойствах')}
          {preview ? <span className="muted"> ({preview})</span> : null}
        </span>
        <select
          value={presetVal}
          onChange={(e) => {
            if (e.target.value === '__custom__') {
              setCustomMode(true)
              if (!s.dateFormat) setRenderSetting('dateFormat', 'DD.MM.YYYY')
            } else {
              setCustomMode(false)
              setRenderSetting('dateFormat', e.target.value)
            }
          }}
        >
          <option value="">{tx('Системный (ОС)')}</option>
          <option value="YYYY-MM-DD">YYYY-MM-DD</option>
          <option value="DD.MM.YYYY">DD.MM.YYYY</option>
          <option value="DD/MM/YYYY">DD/MM/YYYY</option>
          <option value="MM/DD/YYYY">MM/DD/YYYY</option>
          <option value="DD MMM YYYY">DD MMM YYYY</option>
          <option value="__custom__">{tx('Свой формат…')}</option>
        </select>
      </label>
      {presetVal === '__custom__' && (
        <label className="setting">
          <span>{tx('Шаблон даты (YYYY, MM, DD, MMM, HH, mm)')}</span>
          <input value={s.dateFormat} placeholder="DD.MM.YYYY" onChange={(e) => setRenderSetting('dateFormat', e.target.value)} />
        </label>
      )}
      <label className="setting">
        <span>{tx("Отображаемое имя заметок")}</span>
        <select value={s.noteTitleSource} onChange={(e) => setRenderSetting('noteTitleSource', e.target.value as NoteTitleSource)}>
          <option value="filename">{tx("Имя файла")}</option>
          <option value="title">{tx("Свойство title (иначе имя файла)")}</option>
          <option value="h1">{tx("Первый заголовок H1 (иначе имя файла)")}</option>
          <option value="auto">{tx("Свойство title → H1 → имя файла")}</option>
        </select>
      </label>
      <label className="setting">
        <span>{tx("Строгие переносы строк (одиночный перенос не виден при чтении)")}</span>
        <input type="checkbox" checked={s.strictLineBreaks} onChange={(e) => setRenderSetting('strictLineBreaks', e.target.checked)} />
      </label>
    </>
  )
}
