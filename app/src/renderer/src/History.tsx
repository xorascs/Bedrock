import { RotateCcw, X } from 'lucide'
import { useEffect, useMemo, useState } from 'react'
import { confirmDialog } from './ConfirmDialog'
import { AvatarImg } from './Explorer'
import { notify } from './notice'
import { Icon } from './Icon'
import { hunks, lineDiff } from './linediff'
import { useBackHandler } from './mobile'
import { userStyle, type Vault } from './vault'
import { LOCALE, tx } from './i18n.ts'

type Change = { author: string; started: number; ended: number; before: string; after: string }

const when = (ms: number) => {
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  return d.toLocaleString(LOCALE, today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** "Version history": the file's last changes with their authors, and what each one changed, as in GitHub. */
export function HistoryDialog({ vault, id, onClose }: { vault: Vault; id: string; onClose: () => void }) {
  useBackHandler(true, () => (onClose(), true))
  const [changes, setChanges] = useState<Change[] | null>(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(0)
  // 'meta:settings' etc.: the vault's shared settings, kept by the server like a file
  const settingsMap = id.startsWith('meta:') ? id.slice(5) : null
  const path = settingsMap ? tx('Настройки хранилища') : (vault.entry(id)?.path ?? '')

  useEffect(() => {
    // the server's history plus this computer's snapshots (File Recovery), newest first
    const local = settingsMap
      ? Promise.resolve([])
      : vault.localSnapshots(id).then((snaps) =>
          snaps.map((sn, i) => ({ author: tx('Локальный снимок'), started: sn.at, ended: sn.at, before: sn.text, after: snaps[i + 1]?.text ?? vault.text(id) })).filter((c) => c.before !== c.after),
        )
    void Promise.all([window.bedrock.history(id).catch(() => null), local]).then(([server, mine]) => {
      if (!server && !mine.length) return setError(tx('Нет связи с сервером, а локальных снимков у этой заметки нет'))
      setChanges([...(server ?? []), ...mine].sort((x, y) => y.started - x.started))
    })
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])

  const change = changes?.[picked]
  const diff = useMemo(() => (change ? lineDiff(change.before, change.after) : []), [change])
  const stats = (c: Change) => {
    const d = lineDiff(c.before, c.after)
    return { added: d.filter((l) => l.kind === '+').length, removed: d.filter((l) => l.kind === '-').length }
  }

  const restore = async () => {
    if (!change) return
    if (
      !(await confirmDialog({
        title: tx('Восстановить версию?'),
        message: tx("Вернуть «{0}» целиком к состоянию до изменения {1} ({2})? Более поздние изменения тоже уйдут. Это станет новой правкой у всех, её можно отменить (Ctrl+Z) или вернуть отсюда же.", path, change.author, when(change.started)),
        confirmLabel: tx('Восстановить'),
      }))
    ) return
    if (settingsMap) restoreMap(vault.meta.getMap(settingsMap), change.before)
    else vault.restore(id, change.before)
    onClose()
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal history">
        <div className="modal-head">
          <h2>{tx("История версий ")}<span className="muted">· {path}</span></h2>
          <button onClick={onClose} title={tx("Закрыть")} aria-label={tx("Закрыть")}><Icon icon={X} /></button>
        </div>
        {error && <p className="muted">{error}</p>}
        {!error && !changes && <p className="muted">{tx("Загрузка…")}</p>}
        {changes && !changes.length && <p className="muted">{tx("Изменений пока нет: история начинается с первой правки после обновления сервера.")}</p>}
        {changes && changes.length > 0 && (
          <div className="history-body">
            <ul className="history-list">
              {changes.map((c, i) => {
                const s = stats(c)
                return (
                  <li key={c.started} className={i === picked ? 'active' : undefined} onClick={() => setPicked(i)}>
                    <AvatarImg name={c.author} color={userStyle(c.author).color} picture={vault.avatarOf(c.author)} className="history-avatar" />
                    <span className="history-meta">
                      <b>{c.author}</b>
                      <span className="muted">{when(c.started)}{c.ended - c.started > 60_000 ? ` – ${when(c.ended)}` : ''}</span>
                    </span>
                    <span className="history-stats"><span className="add">+{s.added}</span> <span className="del">−{s.removed}</span></span>
                  </li>
                )
              })}
            </ul>
            <div className="history-diff">
              {hunks(diff).map((h, i) => (
                <table key={i} className="diff-hunk">
                  <tbody>
                    {h.map((l, j) => (
                      <tr key={j} className={l.kind === '+' ? 'add' : l.kind === '-' ? 'del' : undefined}>
                        <td className="ln">{l.a ?? ''}</td>
                        <td className="ln">{l.b ?? ''}</td>
                        <td className="sign">{l.kind === ' ' ? '' : l.kind === '-' ? '−' : '+'}</td>
                        <td className="code">{l.text || ' '}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
              <button className="history-restore btn-primary" onClick={restore}><Icon icon={RotateCcw} size={14} />{tx(" Вернуть файл к состоянию до этого изменения")}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Puts a shared settings map back to a saved state (the server stores it as JSON). */
function restoreMap(map: import('yjs').Map<unknown>, json: string) {
  let saved: Record<string, unknown>
  try {
    saved = json.trim() ? JSON.parse(json) : {}
  } catch {
    return void notify(tx('Эту версию настроек не получилось прочитать'))
  }
  map.doc!.transact(() => {
    for (const key of [...map.keys()]) if (!(key in saved)) map.delete(key)
    for (const [key, value] of Object.entries(saved)) if (JSON.stringify(map.get(key)) !== JSON.stringify(value)) map.set(key, value)
  })
}
