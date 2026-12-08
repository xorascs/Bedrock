// GDD Drift indicator: lazily compares latest GitHub commits of Unity files referenced in the active note
// against the note's `verified_at` YAML property (or Yjs lastEdit.at — never local disk mtime).
import { AlertTriangle, Check, ExternalLink } from 'lucide'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { computeDrift, type DriftItem, extractUnityRefs, type GhCommitInfo, resolveUnityPath } from '../../../../shared/github.ts'
import { ensureGithubTree, fetchFileCommit, getTreeState, githubConfig, githubVersion, subscribeGithub } from './githubClient'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { frontmatterProps } from './properties'
import type { Vault } from './vault'

const MAX_REFS_PER_NOTE = 10

function parseBaselineMs(noteText: string, lastEditAt?: number): number {
  const props = frontmatterProps(noteText)
  const raw = props.verified_at
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw.trim().replace(' ', 'T'))
    if (Number.isFinite(t)) return t
  }
  return lastEditAt ?? 0
}

function nowIsoMinute(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function GddDriftBar({ vault, noteId }: { vault: Vault; noteId: string }) {
  const ghVer = useSyncExternalStore(subscribeGithub, githubVersion)
  const vaultVer = useSyncExternalStore(vault.subscribe, () => vault.version)
  const cfg = githubConfig(vault)
  const noteText = vault.text(noteId)
  const entry = vault.entry(noteId)
  const [drift, setDrift] = useState<DriftItem[]>([])

  const resolvedFiles = useMemo(() => {
    if (!cfg) return []
    const tree = getTreeState(cfg)
    if (!tree?.entries.length) return []
    const refs = extractUnityRefs(noteText)
    const out: string[] = []
    for (const r of refs) {
      const hit = resolveUnityPath(r.query, tree.entries, cfg.assetsRoot)
      if (hit.status === 'found' && !out.includes(hit.path)) out.push(hit.path)
      if (out.length >= MAX_REFS_PER_NOTE) break
    }
    return out
  }, [cfg?.repo, cfg?.branch, cfg?.assetsRoot, noteText, ghVer, vaultVer]) // eslint-disable-line react-hooks/exhaustive-deps

  const baselineMs = useMemo(() => parseBaselineMs(noteText, entry?.lastEdit?.at), [noteText, entry?.lastEdit?.at])

  useEffect(() => {
    if (!cfg) {
      setDrift([])
      return
    }
    if (!getTreeState(cfg)?.entries.length) {
      void ensureGithubTree(false, cfg)
      return
    }
    if (!resolvedFiles.length || !baselineMs) {
      setDrift([])
      return
    }
    let alive = true
    void (async () => {
      const commits: Record<string, GhCommitInfo | null> = {}
      await Promise.all(resolvedFiles.map(async (p) => (commits[p] = await fetchFileCommit(p, cfg))))
      if (alive) setDrift(computeDrift(commits, baselineMs))
    })()
    return () => {
      alive = false
    }
  }, [cfg?.repo, cfg?.branch, resolvedFiles.join('|'), baselineMs]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!drift.length) return null

  const first = drift[0]
  const name = first.path.split('/').pop() ?? first.path
  const markVerified = () => {
    if (vault.client.readOnly) return
    vault.setProperty(noteId, 'verified_at', nowIsoMinute())
    setDrift([])
  }

  return (
    <div className="gdd-drift-bar" role="status">
      <Icon icon={AlertTriangle} size={14} />
      <span className="gdd-drift-text">
        {drift.length === 1
          ? tx('Код обновлён позже спеки: {0} ({1})', name, first.commit.sha.slice(0, 7))
          : tx('Код обновлён позже спеки: {0} и ещё {1}', name, drift.length - 1)}
      </span>
      <button type="button" className="gdd-drift-link" onClick={() => void window.bedrock.openInBrowser(first.commit.url)} title={first.commit.message}>
        <Icon icon={ExternalLink} size={12} /> {tx('Diff')}
      </button>
      {!vault.client.readOnly && (
        <button type="button" className="gdd-drift-ok" onClick={markVerified}>
          <Icon icon={Check} size={12} /> {tx('Актуально')}
        </button>
      )}
    </div>
  )
}
