import type { ReactNode } from 'react'
import { type EditorSettings, setEditorSettings, useEditorSettings } from './editorSettings'
import { RenderSettingsSection } from './RenderOptions'
import { Scope } from './Settings'
import { tx } from './i18n.ts'

type Flag = { [K in keyof EditorSettings]: EditorSettings[K] extends boolean ? K : never }[keyof EditorSettings]

/** The "Редактор" section of the settings dialog. */
export function EditorSettingsSection() {
  const s = useEditorSettings()
  const check = (key: Flag, label: string, hint?: string) => (
    <label className="setting">
      <span>
        {label}
        {hint && <small className="muted">{hint}</small>}
      </span>
      <input type="checkbox" checked={s[key]} onChange={(e) => setEditorSettings({ [key]: e.target.checked })} />
    </label>
  )
  const select = (label: string, control: ReactNode) => (
    <label className="setting">
      <span>{label}</span>
      {control}
    </label>
  )
  return (
    <>
      <h3>{tx("Редактор")}</h3>
      <p className="muted modal-note">{tx("Настройки редактора ниже — ")}<Scope />{tx(": только на этом компьютере.")}</p>
      {select(
        tx('Новые вкладки открываются'),
        <select value={s.defaultView} onChange={(e) => setEditorSettings({ defaultView: e.target.value as EditorSettings['defaultView'] })}>
          <option value="editing">{tx("В режиме редактирования")}</option>
          <option value="reading">{tx("В режиме чтения")}</option>
        </select>,
      )}
      {select(
        tx('Режим редактирования по умолчанию'),
        <select value={s.defaultMode} onChange={(e) => setEditorSettings({ defaultMode: e.target.value as EditorSettings['defaultMode'] })}>
          <option value="live">Live Preview</option>
          <option value="source">{tx("Исходный код")}</option>
        </select>,
      )}
      {check('showModeInStatus', tx('Показывать режим в строке состояния'))}
      {check('alwaysFocus', tx('Фокус на новой вкладке'), tx('Курсор сразу в тексте новой вкладки'))}
      {check('reuseExistingTab', tx('IDE-навигация вкладок'), tx('Переключаться на уже открытую вкладку вместо создания дубля'))}
      {check('openInNewTab', tx('Открывать заметки в новой вкладке по умолчанию'), tx('Обычный клик открывает в новой вкладке (пустую вкладку заменяет)'))}
      {check('inlineTitle', tx('Заголовок в тексте'), tx('Имя заметки над текстом, его можно править'))}
      {check('backlinksInDoc', tx('Обратные ссылки внизу заметки'), tx('Показывать бэклинки прямо в конце документа'))}
      {check('doubleTapToEdit', tx('Двойной тап/щелчок в чтении → редактирование'), tx('Отключите, чтобы двойное касание только выделяло слово и не открывало клавиатуру'))}
      {check('spellcheck', tx('Проверка орфографии'))}
      {check('vim', tx('Клавиши Vim'))}
      <h3>{tx("Отображение")}</h3>
      <RenderSettingsSection />
      {check('lineNumbers', tx('Номера строк'))}
      {check('indentGuides', tx('Направляющие отступов'))}
      {check('foldHeading', tx('Сворачивание заголовков'))}
      {check('foldIndent', tx('Сворачивание списков и отступов'))}
      {check('rtl', tx('Справа налево (RTL)'))}
      <h3>{tx("Ввод")}</h3>
      {check('autoPairBrackets', tx('Парные скобки и кавычки'))}
      {check('autoPairMarkdown', tx('Парная разметка'), tx('Символ * _ = ~ ` обрамляет выделенный текст'))}
      {check('smartLists', tx('Умные списки'), tx('Вложенные пункты двигаются и сдвигаются вместе с родителем'))}
      {check('convertHtml', tx('Вставлять HTML как Markdown'), tx('Ctrl+Shift+V — вставить простой текст'))}
      {check('useTabs', tx('Отступ табуляцией'))}
      {select(
        tx('Ширина отступа'),
        <select value={s.tabWidth} onChange={(e) => setEditorSettings({ tabWidth: Number(e.target.value) as 2 | 4 })}>
          <option value={2}>2</option>
          <option value={4}>4</option>
        </select>,
      )}
    </>
  )
}
