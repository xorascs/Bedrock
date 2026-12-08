// Modal for creating a GitHub Issue from the current note and saving its issue number back into YAML frontmatter.
import { CircleDot, ExternalLink, X } from 'lucide'
import { useEffect, useState } from 'react'
import { createGithubIssue, githubConfig } from './githubClient'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { displayName } from './links'
import { notify } from './notice'
import { readFrontmatter } from './properties'
import type { Vault } from './vault'

export function GithubIssueDialog({ vault, noteId, onClose }: { vault: Vault; noteId: string; onClose: () => void }) {
  const cfg = githubConfig(vault)
  const entry = vault.entry(noteId)
  const raw = vault.text(noteId)
  const fm = readFrontmatter(raw)
  const initialBody = raw.slice(fm?.end ?? 0).trim()

  const [title, setTitle] = useState(() => (entry ? displayName(entry.path) : ''))
  const [body, setBody] = useState(initialBody)
  const [labels, setLabels] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<{ number: number; url: string } | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = async () => {
    if (!cfg || !title.trim() || submitting) return
    setSubmitting(true)
    setError('')
    const parsedLabels = labels.split(',').map((s) => s.trim()).filter(Boolean)
    const res = await createGithubIssue({
      repo: cfg.repo,
      title: title.trim(),
      body: body.trim(),
      ...(parsedLabels.length ? { labels: parsedLabels } : {}),
    })
    setSubmitting(false)
    if (!res.ok) return setError(res.error)
    if (!vault.client.readOnly) vault.setProperty(noteId, 'issue', res.number)
    setCreated({ number: res.number, url: res.url })
    notify(tx('Создан Issue #{0} и записан в свойства заметки', res.number), 'info')
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide gh-dialog">
        <div className="modal-head">
          <h2><Icon icon={CircleDot} size={16} /> {tx('Создать GitHub Issue')}</h2>
          <button type="button" onClick={onClose} aria-label={tx('Закрыть')}><Icon icon={X} /></button>
        </div>

        {!cfg ? (
          <p className="error">{tx('Сначала укажите репозиторий GitHub в Настройках хранилища → Unity и GitHub.')}</p>
        ) : created ? (
          <div className="gh-created">
            <p>{tx('Issue #{0} создан в {1} и привязан к заметке.', created.number, cfg.repo)}</p>
            <div className="gh-dialog-actions">
              <button type="button" className="btn-primary" onClick={() => void window.bedrock.openInBrowser(created.url)}>
                <Icon icon={ExternalLink} size={14} /> {tx('Открыть Issue на GitHub')}
              </button>
              <button type="button" onClick={onClose}>{tx('Закрыть')}</button>
            </div>
          </div>
        ) : (
          <>
            <p className="muted modal-note">{cfg.repo}</p>
            <label className="setting">
              <span>{tx('Заголовок')}</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
            </label>
            <label className="setting">
              <span>{tx('Метки')} <small className="muted">{tx('(через запятую, необязательно)')}</small></span>
              <input value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="bug, gameplay" />
            </label>
            <label className="setting gh-dialog-col">
              <span>{tx('Описание')}</span>
              <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            {error && <div className="error">{error}</div>}
            <div className="gh-dialog-actions">
              <button type="button" onClick={onClose}>{tx('Отмена')}</button>
              <button type="button" className="btn-primary" disabled={!title.trim() || submitting} onClick={() => void submit()}>
                {submitting ? tx('Создание…') : tx('Создать Issue')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
