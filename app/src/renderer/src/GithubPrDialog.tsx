// Modal for pushing balance JSON/CSV from ```calc or .base directly into a GitHub Pull Request (via stateless Worker proxy).
import { ExternalLink, GitPullRequest, X } from 'lucide'
import { useEffect, useMemo, useState } from 'react'
import { isAllowedPrExportPath, isValidBranch, lineDiff, prBranchName } from '../../../../shared/github.ts'
import { createBalancePr, githubConfig } from './githubClient'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { notify } from './notice'

export type BalancePrDraft = { suggestedPath: string; content: string; defaultTitle: string }

export function GithubPrDialog({ draft, onClose }: { draft: BalancePrDraft; onClose: () => void }) {
  const cfg = githubConfig()
  const [path, setPath] = useState(draft.suggestedPath)
  const [branch, setBranch] = useState(() => prBranchName(draft.suggestedPath))
  const [title, setTitle] = useState(draft.defaultTitle)
  const [body, setBody] = useState('')
  const [before, setBefore] = useState<string | null | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<{ number: number; url: string; branch: string } | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Fetch existing file from GitHub base branch to show live diff preview
  useEffect(() => {
    if (!cfg || !isAllowedPrExportPath(path)) {
      setBefore(undefined)
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ repo: cfg.repo, branch: cfg.branch, path: path.trim() })
      void window.bedrock.ghRequest(`/gh/file?${qs}`).then((res) => {
        if (!alive) return
        setBefore(res.status === 200 ? (res.text ?? '') : null)
      })
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [cfg?.repo, cfg?.branch, path])

  const diff = useMemo(() => (before === undefined ? [] : lineDiff(before, draft.content)), [before, draft.content])
  const pathOk = isAllowedPrExportPath(path)
  const branchOk = isValidBranch(branch) && branch.trim() !== cfg?.branch

  const submit = async () => {
    if (!cfg || !pathOk || !branchOk || !title.trim() || submitting) return
    setSubmitting(true)
    setError('')
    const res = await createBalancePr({
      repo: cfg.repo,
      baseBranch: cfg.branch,
      branchName: branch.trim(),
      path: path.trim(),
      content: draft.content,
      title: title.trim(),
      body: body.trim() || undefined,
    })
    setSubmitting(false)
    if (!res.ok) return setError(res.error)
    setCreated({ number: res.number, url: res.url, branch: res.branch })
    notify(tx('Создан PR #{0} в GitHub', res.number), 'info')
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide gh-dialog">
        <div className="modal-head">
          <h2><Icon icon={GitPullRequest} size={16} /> {tx('Отправить PR в GitHub')}</h2>
          <button type="button" onClick={onClose} aria-label={tx('Закрыть')}><Icon icon={X} /></button>
        </div>

        {!cfg ? (
          <p className="error">{tx('Сначала укажите репозиторий GitHub в Настройках хранилища → Unity и GitHub.')}</p>
        ) : created ? (
          <div className="gh-created">
            <p>{tx('Pull Request #{0} создан в ветке «{1}».', created.number, created.branch)}</p>
            <div className="gh-dialog-actions">
              <button type="button" className="btn-primary" onClick={() => void window.bedrock.openInBrowser(created.url)}>
                <Icon icon={ExternalLink} size={14} /> {tx('Открыть PR на GitHub')}
              </button>
              <button type="button" onClick={onClose}>{tx('Закрыть')}</button>
            </div>
          </div>
        ) : (
          <>
            <p className="muted modal-note">{cfg.repo} ← {cfg.branch}</p>
            <label className="setting">
              <span>{tx('Путь к файлу в репо')} <small className="muted">(.json, .csv, .txt)</small></span>
              <input value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
            </label>
            <label className="setting">
              <span>{tx('Новая ветка')}</span>
              <input value={branch} onChange={(e) => setBranch(e.target.value)} spellCheck={false} />
            </label>
            <label className="setting">
              <span>{tx('Заголовок PR')}</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="setting gh-dialog-col">
              <span>{tx('Описание (необязательно)')}</span>
              <textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder={tx('Что изменилось в балансе…')} />
            </label>

            <div className="gh-diff-box">
              <div className="gh-diff-head muted">
                {before === undefined
                  ? tx('Загрузка сравнения с веткой {0}…', cfg.branch)
                  : before === null
                    ? tx('Новый файл ({0} строк)', draft.content.split('\n').length)
                    : tx('Изменения относительно {0}', cfg.branch)}
              </div>
              {diff.length > 0 && (
                <pre className="gh-diff-pre">
                  {diff.map((d, i) => (
                    <div key={i} className={`gh-diff-line is-${d.kind}`}>
                      {d.kind === 'add' ? '+ ' : d.kind === 'del' ? '- ' : '  '}
                      {d.text}
                    </div>
                  ))}
                </pre>
              )}
            </div>

            {error && <div className="error">{error}</div>}
            <div className="gh-dialog-actions">
              <button type="button" onClick={onClose}>{tx('Отмена')}</button>
              <button type="button" className="btn-primary" disabled={!pathOk || !branchOk || !title.trim() || submitting} onClick={() => void submit()}>
                {submitting ? tx('Отправка…') : tx('Создать PR')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
