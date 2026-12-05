import { useEffect, useState } from 'react'
import { type PropertiesMode, onRenderChange, renderSettings, setRenderSetting } from './renderSettings'
import { tx } from './i18n.ts'

/** Personal settings for how notes render: a section for the settings modal. */
export function RenderSettingsSection() {
  const [s, setS] = useState(renderSettings)
  useEffect(() => onRenderChange(() => setS(renderSettings())), [])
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
        <span>{tx("Строгие переносы строк (одиночный перенос не виден при чтении)")}</span>
        <input type="checkbox" checked={s.strictLineBreaks} onChange={(e) => setRenderSetting('strictLineBreaks', e.target.checked)} />
      </label>
    </>
  )
}
