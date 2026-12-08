// Right-sidebar panel "GDD ↔ GitHub": compares Unity paths mentioned across vault notes against the cached GitHub tree
// without writing any asset index into Yjs / Durable Object SQLite.
import { FilePlus, RefreshCw, Settings2 } from 'lucide'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { extractUnityRefs, resolveUnityPath } from '../../../../shared/github.ts'
import { ensureGithubTree, getTreeState, githubConfig, githubVersion, openUnityPreview, subscribeGithub } from './githubClient'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { displayName } from './links'
import { applyTemplateProperties } from './properties'
import { fillTemplate } from './templates'
import type { Vault } from './vault'

const EXT_FILTERS = ['', '.cs', '.prefab', '.unity', '.wav', '.asset'] as const

export function UnityAuditPanel({
  vault,
  onOpenNote,
  onOpenVaultSettings,
}: {
  vault: Vault
  onOpenNote: (id: string) => void
  onOpenVaultSettings: () => void
}) {
  const vaultVer = useSyncExternalStore(vault.subscribe, () => vault.version)
  const ghVer = useSyncExternalStore(subscribeGithub, githubVersion)
  const cfg = githubConfig(vault)
  const tree = getTreeState(cfg)
  const [tab, setTab] = useState<'missing' | 'undoc'>('missing')
  const [filter, setFilter] = useState('')
  const [ext, setExt] = useState<(typeof EXT_FILTERS)[number]>('')

  useEffect(() => {
    if (cfg && !tree) void ensureGithubTree(false, cfg)
  }, [cfg?.repo, cfg?.branch]) // eslint-disable-line react-hooks/exhaustive-deps

  const { missingInRepo, missingInGdd } = useMemo(() => {
    const entries = tree?.entries ?? []
    const rootPrefix = cfg?.assetsRoot ? `${cfg.assetsRoot.toLowerCase()}/` : ''
    const referencedPaths = new Set<string>()
    const missingMap = new Map<string, { query: string; notes: { id: string; path: string }[] }>()

    for (const note of vault.list()) {
      if (!note.path.endsWith('.md')) continue
      const refs = extractUnityRefs(vault.text(note.id))
      for (const r of refs) {
        const hit = entries.length ? resolveUnityPath(r.query, entries, cfg?.assetsRoot) : null
        if (hit?.status === 'found') {
          referencedPaths.add(hit.path.toLowerCase())
        } else if (hit?.status === 'ambiguous') {
          for (const m of hit.matches) referencedPaths.add(m.toLowerCase())
        } else if (entries.length) {
          const k = r.query.toLowerCase()
          const prev = missingMap.get(k) ?? { query: r.query, notes: [] }
          if (!prev.notes.some((n) => n.id === note.id)) prev.notes.push({ id: note.id, path: note.path })
          missingMap.set(k, prev)
        }
      }
    }

    const undoc = entries
      .filter((e) => (!rootPrefix || e.path.toLowerCase().startsWith(rootPrefix)) && !referencedPaths.has(e.path.toLowerCase()))
      .map((e) => e.path)

    return {
      missingInRepo: [...missingMap.values()].sort((a, b) => a.query.localeCompare(b.query)),
      missingInGdd: undoc.sort((a, b) => a.localeCompare(b)),
    }
  }, [vault, vaultVer, ghVer, tree?.sha, tree?.entries.length, cfg?.assetsRoot]) // eslint-disable-line react-hooks/exhaustive-deps

  const q = filter.trim().toLowerCase()
  const matchFilter = (p: string) => (!ext || p.toLowerCase().endsWith(ext)) && (!q || p.toLowerCase().includes(q))
  const shownMissing = missingInRepo.filter((m) => matchFilter(m.query))
  const shownUndoc = missingInGdd.filter(matchFilter)

  const createNoteForAsset = (assetPath: string) => {
    if (vault.client.readOnly) return
    const stem = (assetPath.split('/').pop() ?? 'Asset').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|#^[\]]/g, '-').trim() || 'Asset'
    let path = `${stem}.md`
    for (let n = 2; vault.idByPath(path); n++) path = `${stem} ${n}.md`
    const tplPath = vault.settings().newNoteTemplate
    const tplId = tplPath ? vault.idByPath(tplPath) : undefined
    let body = `# ${stem}\n\nФайл в Unity: [[unity:${assetPath}]]\n`
    if (tplId) {
      const filled = fillTemplate(vault.text(tplId), stem, vault.settings())
      const { noteText, body: tplBody } = applyTemplateProperties('', filled)
      body = `${(noteText + tplBody).trimEnd()}\n\n${body}`
    }
    const created = vault.createAt(path, body)
    if ('error' in created) return
    vault.setProperty(created.id, 'unity_file', assetPath)
    onOpenNote(created.id)
  }

  if (!cfg) {
    return (
      <div className="unity-audit-empty">
        <p className="muted">{tx('Укажите репозиторий GitHub проекта Unity в настройках хранилища, чтобы проверять ссылки и сверять GDD с кодом.')}</p>
        <button type="button" onClick={onOpenVaultSettings}>
          <Icon icon={Settings2} size={14} /> {tx('Настройки хранилища…')}
        </button>
      </div>
    )
  }

  return (
    <div className="unity-audit">
      <div className="unity-audit-head">
        <span className="unity-audit-repo" title={`${cfg.repo}@${cfg.branch}`}>
          {cfg.repo}
          {tree?.sha && <small className="muted"> · {tree.sha.slice(0, 7)}</small>}
        </span>
        <button
          type="button"
          className="icon-btn"
          title={tx('Обновить дерево GitHub')}
          aria-label={tx('Обновить дерево GitHub')}
          disabled={tree?.loading}
          onClick={() => void ensureGithubTree(true, cfg)}
        >
          <Icon icon={RefreshCw} size={14} />
        </button>
      </div>

      {tree?.error && <div className="error unity-audit-error">{tree.error}</div>}

      <div className="unity-audit-tabs">
        <button type="button" className={tab === 'missing' ? 'active' : ''} onClick={() => setTab('missing')}>
          {tx('Нет в репо')} ({shownMissing.length})
        </button>
        <button type="button" className={tab === 'undoc' ? 'active' : ''} onClick={() => setTab('undoc')}>
          {tx('Нет в GDD')} ({shownUndoc.length})
        </button>
      </div>

      <div className="unity-audit-filters">
        <input placeholder={tx('Фильтр по пути…')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select value={ext} onChange={(e) => setExt(e.target.value as (typeof EXT_FILTERS)[number])} aria-label={tx('Тип файла')}>
          <option value="">{tx('Все')}</option>
          {EXT_FILTERS.filter(Boolean).map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
      </div>

      <div className="unity-audit-list">
        {tree?.loading && !tree.entries.length && <div className="muted">{tx('Загрузка дерева GitHub…')}</div>}

        {tab === 'missing' && (
          shownMissing.length === 0 ? (
            <div className="muted">{tx('Все упомянутые пути Unity найдены в ветке.')}</div>
          ) : (
            shownMissing.map((item) => (
              <div key={item.query} className="unity-audit-row">
                <div className="unity-audit-path is-missing" title={item.query}>{item.query}</div>
                <div className="unity-audit-notes">
                  {item.notes.map((n) => (
                    <a key={n.id} className="internal-link" onClick={() => onOpenNote(n.id)}>{displayName(n.path)}</a>
                  ))}
                </div>
              </div>
            ))
          )
        )}

        {tab === 'undoc' && (
          shownUndoc.length === 0 ? (
            <div className="muted">{tx('Все файлы в выбранной папке упомянуты в GDD.')}</div>
          ) : (
            shownUndoc.slice(0, 200).map((assetPath) => (
              <div key={assetPath} className="unity-audit-row is-undoc">
                <a className="unity-audit-path" title={assetPath} onClick={() => openUnityPreview(assetPath)}>
                  {assetPath.replace(cfg.assetsRoot ? `${cfg.assetsRoot}/` : '', '')}
                </a>
                {!vault.client.readOnly && (
                  <button type="button" className="icon-btn" title={tx('Создать заметку GDD для этого файла')} onClick={() => createNoteForAsset(assetPath)}>
                    <Icon icon={FilePlus} size={13} />
                  </button>
                )}
              </div>
            ))
          )
        )}
        {tab === 'undoc' && shownUndoc.length > 200 && (
          <div className="muted">{tx('Показаны первые 200 из {0} — уточните фильтр.', shownUndoc.length)}</div>
        )}
      </div>
    </div>
  )
}
