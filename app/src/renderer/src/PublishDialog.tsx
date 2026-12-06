import { X } from 'lucide'
import { hashSitePassword } from '../../../../shared/sitePassword.ts'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Icon } from './Icon'
import { linkTargets } from './links'
import { frontmatterProps } from './properties'
import type { Vault } from './vault'
import './PublishDialog.css'
import { tx } from './i18n.ts'

/** Shared site settings (meta map 'publish'); the server renders the site from them. */
type SiteSettings = {
  enabled?: boolean
  title?: string
  includeFolders?: string[]
  excludeFolders?: string[]
  password?: string // PBKDF2 with salt (shared/sitePassword.ts): the vault never holds the password itself
  noindex?: boolean
  homepage?: string
  theme?: 'light' | 'dark' | 'auto'
  lang?: 'ru' | 'en'
}

const folderOf = (f: string) => {
  const s = f.trim().replace(/^\/+|\/+$/g, '')
  return s ? `${s}/` : ''
}
const inFolder = (path: string, folders?: string[]) => (folders ?? []).some((f) => path.startsWith(folderOf(f)))
const byFolders = (path: string, s: SiteSettings) => inFolder(path, s.includeFolders) && !inFolder(path, s.excludeFolders)
const folderList = (text: string) => text.split(',').map((f) => f.trim()).filter(Boolean)

/** "Publish": site settings and which notes are on the public site (`siteUrl`: the site's address). */
export function PublishDialog({ vault, siteUrl, onClose }: { vault: Vault; siteUrl: string; onClose: () => void }) {
  useSyncExternalStore(vault.subscribe, () => vault.version)
  const map = vault.meta.getMap<unknown>('publish')
  const [, bump] = useState(0)
  useEffect(() => {
    const changed = () => bump((n) => n + 1)
    map.observe(changed)
    return () => map.unobserve(changed)
  }, [map])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])
  const s = map.toJSON() as SiteSettings
  const set = (key: keyof SiteSettings, value: unknown) => (value === '' || value === false || value === undefined ? map.delete(key) : map.set(key, value))
  const [include, setInclude] = useState((s.includeFolders ?? []).join(', '))
  const [exclude, setExclude] = useState((s.excludeFolders ?? []).join(', '))
  const [password, setPassword] = useState('')
  const [filter, setFilter] = useState('')
  const [copied, setCopied] = useState(false)

  const notes = useMemo(
    () =>
      vault
        .list()
        .map((n) => {
          const flag = frontmatterProps(vault.text(n.id)).publish
          return { ...n, flag, on: flag === true || (flag !== false && byFolders(n.path, s)) }
        })
        .sort((a, b) => Number(b.on) - Number(a.on) || a.path.localeCompare(b.path)),
    [vault.version, s.includeFolders?.join(), s.excludeFolders?.join()],
  )
  const shown = notes.filter((n) => n.path.toLowerCase().includes(filter.toLowerCase()))
  // The property only where folders don't already decide it, so notes stay clean.
  const toggle = (id: string, path: string, on: boolean) => vault.setProperty(id, 'publish', on === byFolders(path, s) ? null : on)
  /** "Add linked": notes the published ones link to, not published yet (unless marked publish: false). */
  const linked = notes.filter((n) => !n.on && n.flag !== false && notes.some((p) => p.on && linkTargets(vault.text(p.id)).some((t) => vault.resolve(t) === n.id)))

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide publish">
        <div className="modal-head">
          <h2>{tx("Публикация")}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <label className="setting">
          <span>{tx("Сайт включён")}<small className="muted">{tx("Открыт всем, у кого есть адрес")}</small></span>
          <input type="checkbox" checked={!!s.enabled} onChange={(e) => set('enabled', e.target.checked)} />
        </label>
        {s.enabled && (
          <div className="publish-url">
            <a href={siteUrl} target="_blank" rel="noreferrer">{siteUrl}</a>
            <button onClick={() => void navigator.clipboard.writeText(siteUrl).then(() => setCopied(true))}>{copied ? tx('Скопировано') : tx('Копировать')}</button>
          </div>
        )}
        <label className="setting">
          <span>{tx("Название")}</span>
          <input value={s.title ?? ''} placeholder="Bedrock" onChange={(e) => set('title', e.target.value)} />
        </label>
        <label className="setting">
          <span>{tx("Главная страница")}<small className="muted">{tx("Путь заметки")}</small></span>
          <input list="publish-notes" value={s.homepage ?? ''} placeholder={tx("Список страниц")} onChange={(e) => set('homepage', e.target.value)} />
        </label>
        <datalist id="publish-notes">{notes.filter((n) => n.on).map((n) => <option key={n.id} value={n.path} />)}</datalist>
        <label className="setting">
          <span>{tx("Тема")}</span>
          <select value={s.theme ?? 'auto'} onChange={(e) => set('theme', e.target.value === 'auto' ? '' : e.target.value)}>
            <option value="auto">{tx("Как в системе")}</option>
            <option value="light">{tx("Светлая")}</option>
            <option value="dark">{tx("Тёмная")}</option>
          </select>
        </label>
        <label className="setting">
          <span>{tx("Язык сайта")}</span>
          <select value={s.lang ?? 'ru'} onChange={(e) => set('lang', e.target.value === 'ru' ? '' : e.target.value)}>
            <option value="ru">Русский</option>
            <option value="en">English</option>
          </select>
        </label>
        <label className="setting">
          <span>{tx("Не показывать в поисковиках")}</span>
          <input type="checkbox" checked={!!s.noindex} onChange={(e) => set('noindex', e.target.checked)} />
        </label>
        <h3>{tx("Что публикуется")}</h3>
        <p className="modal-note muted">{tx("Заметки со свойством ")}<code>publish: true</code>{tx(", а также заметки из включённых папок, кроме исключённых и помеченных ")}<code>publish: false</code>.</p>
        <label className="setting">
          <span>{tx("Включённые папки")}<small className="muted">{tx("Через запятую; «/» — всё хранилище")}</small></span>
          <input value={include} placeholder={tx("Блог, Документация")} onChange={(e) => setInclude(e.target.value)} onBlur={() => set('includeFolders', folderList(include).length ? folderList(include) : '')} />
        </label>
        <label className="setting">
          <span>{tx("Исключённые папки")}</span>
          <input value={exclude} placeholder={tx("Блог/Черновики")} onChange={(e) => setExclude(e.target.value)} onBlur={() => set('excludeFolders', folderList(exclude).length ? folderList(exclude) : '')} />
        </label>
        <h3>{tx("Пароль")}</h3>
        <div className="setting">
          <span>{s.password ? tx('Сайт закрыт паролем') : tx('Без пароля')}</span>
          <span className="publish-password">
            <input type="password" value={password} placeholder={s.password ? tx('Новый пароль') : tx('Пароль')} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn-primary" disabled={!password} onClick={() => void hashSitePassword(password).then((h) => (set('password', h), setPassword('')))}>{tx("Задать")}</button>
            {s.password && <button onClick={() => set('password', '')}>{tx("Убрать")}</button>}
          </span>
        </div>
        <h3>{tx("Заметки · ")}{notes.filter((n) => n.on).length}{tx(" из ")}{notes.length}</h3>
        <div className="publish-tools">
          <input className="publish-filter" value={filter} placeholder={tx("Найти заметку")} onChange={(e) => setFilter(e.target.value)} />
          <button disabled={!linked.length} title={linked.map((n) => n.path).join('\n')} onClick={() => linked.forEach((n) => toggle(n.id, n.path, true))}>
            {tx("Добавить связанные")} ({linked.length})
          </button>
        </div>
        <ul className="publish-list">
          {shown.map((n) => (
            <li key={n.id}>
              <label>
                <input type="checkbox" checked={n.on} onChange={(e) => toggle(n.id, n.path, e.target.checked)} />
                <span>{n.path.replace(/\.md$/, '')}</span>
                {typeof n.flag === 'boolean' && <small className="muted">publish: {String(n.flag)}</small>}
              </label>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
