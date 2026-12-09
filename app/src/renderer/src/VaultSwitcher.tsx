// Several vaults: a switcher (popover) and «Управление хранилищами…» (add, rename the label, remove from the list).
import { ChevronsUpDown, Trash2, X } from 'lucide'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import type { AccountInfo, Config, VaultInfo } from '../../preload/index.ts'
import { confirmDialog } from './ConfirmDialog'
import { DEFAULT_SERVER } from './defaultServer'
import { AvatarImg } from './Explorer'
import { Icon } from './Icon'
import { isAndroid, isNonDesktop, isWeb, useBackHandler } from './mobile'
import { notify } from './notice'
import { Scope } from './Settings'
import { userStyle } from './vault'
import './settings.css'
import { tx } from './i18n.ts'

function useVaults(): [VaultInfo[], () => void] {
  const [vaults, setVaults] = useState<VaultInfo[]>([])
  const reload = () => void window.bedrock.listVaults().then(setVaults)
  useEffect(reload, [])
  return [vaults, reload]
}

/** For the bottom of the left sidebar. */
export function VaultSwitcher() {
  const [vaults] = useVaults()
  const [open, setOpen] = useState(false)
  const [managing, setManaging] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const active = vaults.find((v) => v.active)
  return (
    <div className="vault-switcher" ref={root}>
      <button onClick={() => setOpen(!open)} title={tx("Сменить хранилище")} aria-expanded={open}>
        <span>{active?.label ?? tx('Хранилище')}</span>
        <Icon icon={ChevronsUpDown} size={14} />
      </button>
      {open && (
        <div className="vault-popover" role="menu">
          {vaults.map((v) => (
            <button key={v.id} role="menuitem" className={v.active ? 'is-on' : ''} onClick={() => (setOpen(false), !v.active && void window.bedrock.switchVault(v.id))}>
              {v.label}
              <small className="muted">{v.vaultId}</small>
            </button>
          ))}
          <hr />
          <button role="menuitem" onClick={() => (setOpen(false), setManaging(true))}>{tx("Управление хранилищами…")}</button>
        </div>
      )}
      {managing && <ManageVaults onClose={() => setManaging(false)} />}
    </div>
  )
}

export function ManageVaults({ onClose }: { onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  const [vaults, reload] = useVaults()
  const [adding, setAdding] = useState(false)
  const remove = async (v: VaultInfo) => {
    if (
      !(await confirmDialog({
        title: tx('Убрать хранилище?'),
        message: isWeb()
          ? tx('Удалить локальный кэш «{0}» из браузера? Данные на сервере останутся.', v.label)
          : isAndroid()
            ? tx('Удалить локальную копию «{0}» с телефона? Данные на сервере останутся.', v.label)
            : tx("Убрать «{0}» из списка? Папка {1} и заметки останутся на диске.", v.label, v.vaultPath),
        confirmLabel: tx('Убрать'),
        danger: true,
      }))
    ) return
    // Only the open vault has a live sign-in to the server; deleting server data is for server admins.
    const who = v.active ? await window.bedrock.checkServer() : null
    if (
      who && typeof who !== 'string' && who.isAdmin &&
      (await confirmDialog({
        title: tx('Удалить и с сервера?'),
        message: tx('Удалить «{0}» с сервера навсегда? Заметки, вложения и история будут удалены для всех пользователей. Устройства, где хранилище осталось, при подключении загрузят свою копию снова.', v.label),
        confirmLabel: tx('Удалить с сервера'),
        cancelLabel: tx('Оставить на сервере'),
        danger: true,
      }))
    ) {
      const err = await window.bedrock.purgeVaultOnServer()
      if (err) return void notify(tx(err))
    }
    await window.bedrock.removeVault(v.id)
    reload()
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide">
        <div className="modal-head">
          <h2>{tx("Хранилища")}</h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        <p className="muted modal-note">{tx("Список хранилищ на этом компьютере — ")}<Scope />.</p>
        {vaults.map((v) => (
          <div key={v.id} className="vault-row">
            <span style={{ flex: 1 }}>
              <input
                key={v.label}
                defaultValue={v.label}
                aria-label={tx("Название")}
                onBlur={(e) => e.target.value.trim() && e.target.value !== v.label && void window.bedrock.renameVault(v.id, e.target.value).then(reload)}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <small className="muted">{v.vaultPath} · {v.vaultId} · {v.userName}</small>
            </span>
            {v.active ? <span className="muted">{tx("открыто")}</span> : <button className="secondary" onClick={() => void window.bedrock.switchVault(v.id)}>{tx("Открыть")}</button>}
            <button className="icon-btn" title={tx("Убрать из списка")} aria-label={tx("Убрать из списка")} onClick={() => void remove(v)}>
              <Icon icon={Trash2} />
            </button>
          </div>
        ))}
        {adding ? <AddVault onCancel={() => setAdding(false)} /> : <button className="secondary" onClick={() => setAdding(true)}>{tx("Добавить хранилище…")}</button>}
      </div>
    </div>
  )
}

/** The same fields as the first-run setup; saving adds the vault and switches to it. */
function AddVault({ onCancel }: { onCancel: () => void }) {
  const nonDesktop = isNonDesktop()
  const web = isWeb()
  const [account, setAccount] = useState<AccountInfo['account']>(null)
  const [form, setForm] = useState<Config & { label: string }>({
    label: '',
    vaultPath: web ? 'Память браузера (IndexedDB)' : nonDesktop ? 'Память приложения' : '',
    serverUrl: DEFAULT_SERVER,
    vaultId: 'main',
    userName: '',
    accessKey: '',
  })
  useEffect(() => {
    void Promise.all([window.bedrock.getAccount(), window.bedrock.getConfig()]).then(([acc, cfg]) => {
      const a = acc?.account ?? null
      setAccount(a)
      const autoName = a ? (a.name || a.email) : (cfg?.userName ?? '')
      setForm((prev) => ({
        ...prev,
        serverUrl: prev.serverUrl || cfg?.serverUrl || '',
        userName: prev.userName || autoName,
      }))
    })
  }, [])
  const [error, setError] = useState('')
  const field = (key: 'label' | 'vaultPath' | 'serverUrl' | 'vaultId' | 'userName' | 'accessKey') => ({
    value: form[key] ?? '',
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  })
  const pick = async () => {
    const path = await window.bedrock.pickFolder()
    if (path) setForm({ ...form, vaultPath: path })
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const userName = form.userName.trim() || account?.name || account?.email || ''
    setError((await window.bedrock.addVault({ ...form, userName })) ?? '')
  }
  return (
    <form className="vault-add" onSubmit={save}>
      <h3>{tx("Новое хранилище")}</h3>
      <label>{tx("Название в списке")}<input {...field('label')} placeholder={tx("Как хранилище на сервере")} /></label>
      {!nonDesktop && (
        <label>
          {tx("Папка на этом компьютере")}
          <div className="row">
            <input {...field('vaultPath')} readOnly required placeholder={tx("Не выбрана")} />
            <button type="button" className="secondary" onClick={pick}>{tx("Выбрать…")}</button>
          </div>
        </label>
      )}
      <label>{tx("Сервер")}<input {...field('serverUrl')} required /></label>
      <label>{tx("Хранилище на сервере")}<input {...field('vaultId')} required /></label>
      {account ? (
        <div className="account-chip">
          <AvatarImg name={account.name || account.email} color={userStyle(account.name || account.email).color} picture={account.picture} className="history-avatar" />
          <span><strong>{account.name || account.email}</strong> <small className="muted">({account.email})</small></span>
        </div>
      ) : (
        <label>{tx("Ваше имя")}<input {...field('userName')} required /></label>
      )}
      <label>{tx("Ключ доступа")}<input {...field('accessKey')} type="password" autoComplete="off" /></label>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="submit" className="btn-primary">{tx("Добавить и открыть")}</button>
        <button type="button" className="secondary" onClick={onCancel}>{tx("Отмена")}</button>
      </div>
    </form>
  )
}
