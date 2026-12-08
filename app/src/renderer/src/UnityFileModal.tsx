// On-demand preview modal for Unity project files (.cs, .wav, .prefab, .unity, .json, .shader)
// backed by local disk (when unityRoot is configured on Desktop) or the stateless GitHub proxy (Web/Android/Desktop).
import { ExternalLink, FileCode2, FolderOpen, Image, X } from 'lucide'
import { useEffect, useMemo, useRef, useState } from 'react'
import { resolveUnityPath, unityImageMime } from '../../../../shared/github.ts'
import { ensureGithubTree, getTreeState, githubBlobUrl, githubConfig, loadUnityFile } from './githubClient'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { highlightCode } from './markdown'
import { createMediaPlayer } from './mediaPlayer'
import { isNonDesktop } from './mobile'

const AUDIO_EXTS = new Set(['wav', 'ogg', 'mp3'])
const YAML_EXTS = new Set(['prefab', 'unity', 'asset', 'mat', 'anim', 'controller'])
const CODE_LANG: Record<string, string> = {
  cs: 'csharp',
  json: 'json',
  shader: 'cpp',
  hlsl: 'cpp',
  cginc: 'cpp',
  yaml: 'yaml',
  yml: 'yaml',
  prefab: 'yaml',
  unity: 'yaml',
  asset: 'yaml',
  xml: 'xml',
  md: 'markdown',
}

function summarizeUnityYaml(text: string): { gameObjects: number; scripts: string[]; bytes: number } {
  const gameObjects = (text.match(/^--- !u!1 &/gm) ?? []).length
  const scripts = [...new Set([...text.matchAll(/m_Script:\s*\{[^}]*guid:\s*([0-9a-f]{32})/gi)].map((m) => m[1]))]
  return { gameObjects, scripts, bytes: new TextEncoder().encode(text).byteLength }
}

export function UnityFileModal({ query, onClose }: { query: string; onClose: () => void }) {
  const cfg = githubConfig()
  const [pickedPath, setPickedPath] = useState<string | null>(null)
  const [resolvedPath, setResolvedPath] = useState<string | null>(null)
  const [matches, setMatches] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [text, setText] = useState<string | null>(null)
  const [source, setSource] = useState<'local' | 'github' | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [selectedLine, setSelectedLine] = useState<number | undefined>(undefined)
  const codeRef = useRef<HTMLElement>(null)
  const audioHostRef = useRef<HTMLDivElement>(null)

  const ext = (resolvedPath ?? query).split('.').pop()?.toLowerCase() ?? ''
  const isAudio = AUDIO_EXTS.has(ext)
  const isImage = !!unityImageMime(resolvedPath ?? query)
  const isUnityYaml = YAML_EXTS.has(ext)

  useEffect(() => {
    setPickedPath(null)
  }, [query])

  useEffect(() => {
    let alive = true
    let createdBlobUrl: string | null = null
    setLoading(true)
    setError('')
    setText(null)
    setAudioUrl(null)
    setImageUrl(null)

    void (async () => {
      const tree = getTreeState(cfg) ?? (await ensureGithubTree(false, cfg))
      if (!alive) return
      let targetPath = (pickedPath ?? query).trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/#L?\d+$/i, '')
      if (!pickedPath) {
        setMatches([])
        const lineMatch = /#L?(\d+)$/i.exec(query.trim())
        setSelectedLine(lineMatch ? Number(lineMatch[1]) : undefined)
        if (tree?.entries.length) {
          const r = resolveUnityPath(targetPath, tree.entries, cfg?.assetsRoot)
          if (r.status === 'found') targetPath = r.path
          else if (r.status === 'ambiguous') {
            setMatches(r.matches)
            targetPath = r.matches[0]
          }
        }
      }
      setResolvedPath(targetPath)

      const fileExt = targetPath.split('.').pop()?.toLowerCase() ?? ''
      const imgMime = unityImageMime(targetPath)
      const binary = AUDIO_EXTS.has(fileExt) || !!imgMime
      const res = await loadUnityFile(targetPath, binary, cfg)
      if (!alive) return
      setSource(res.source)
      if (res.error) {
        setError(res.error)
        setLoading(false)
        return
      }
      if (binary && res.bytes) {
        const mime = imgMime
          ? (res.contentType?.startsWith('image/') ? res.contentType : imgMime)
          : (res.contentType || (fileExt === 'mp3' ? 'audio/mpeg' : fileExt === 'ogg' ? 'audio/ogg' : 'audio/wav'))
        const copy = new Uint8Array(res.bytes.byteLength)
        copy.set(res.bytes)
        createdBlobUrl = URL.createObjectURL(new Blob([copy], { type: mime }))
        if (imgMime) setImageUrl(createdBlobUrl)
        else setAudioUrl(createdBlobUrl)
      } else {
        setText(res.text ?? '')
      }
      setLoading(false)
    })()

    return () => {
      alive = false
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl)
    }
  }, [query, pickedPath, cfg?.repo, cfg?.branch, cfg?.assetsRoot])

  // Syntax highlight code using the app's @lezer/highlight registry
  useEffect(() => {
    const el = codeRef.current
    if (!el || text == null || isAudio || isImage) return
    el.textContent = text
    const lang = CODE_LANG[ext]
    if (lang) void highlightCode(el, lang, text)
  }, [text, ext, isAudio, isImage])

  // Mount Frost-and-slate mediaPlayer for .wav/.ogg/.mp3
  useEffect(() => {
    const host = audioHostRef.current
    if (!host || !audioUrl) return
    host.replaceChildren(createMediaPlayer(audioUrl, 'audio'))
    return () => host.replaceChildren()
  }, [audioUrl])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const lines = useMemo(() => (text == null ? [] : text.split('\n')), [text])
  const yamlSummary = useMemo(() => (isUnityYaml && text ? summarizeUnityYaml(text) : null), [isUnityYaml, text])
  const ghUrl = resolvedPath ? githubBlobUrl(resolvedPath, selectedLine, cfg) : null

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide unity-preview-modal">
        <div className="modal-head">
          <h2 className="unity-preview-title" title={resolvedPath ?? query}>
            <Icon icon={isImage ? Image : FileCode2} size={16} /> {resolvedPath ?? query}
          </h2>
          <div className="unity-preview-actions">
            {source && <span className="scope">{source === 'local' ? tx('локальный диск') : 'GitHub'}</span>}
            {source === 'local' && resolvedPath && (
              <>
                <button type="button" onClick={() => void window.bedrock.openUnityFile(resolvedPath, false)}>{tx('Открыть в IDE')}</button>
                <button type="button" title={tx('Показать в проводнике')} onClick={() => void window.bedrock.openUnityFile(resolvedPath, true)}>
                  <Icon icon={FolderOpen} size={14} />
                </button>
              </>
            )}
            {ghUrl && (
              <button type="button" onClick={() => void window.bedrock.openInBrowser(ghUrl)}>
                <Icon icon={ExternalLink} size={14} /> GitHub{selectedLine ? ` #L${selectedLine}` : ''}
              </button>
            )}
            <button type="button" onClick={onClose} aria-label={tx('Закрыть')}><Icon icon={X} /></button>
          </div>
        </div>

        {matches.length > 1 && (
          <div className="unity-preview-matches muted">
            {tx('Найдено несколько файлов:')}
            {matches.slice(0, 6).map((m) => (
              <button key={m} type="button" className={m === resolvedPath ? 'active' : ''} onClick={() => setPickedPath(m)}>
                {m}
              </button>
            ))}
          </div>
        )}

        {loading && <div className="muted unity-preview-state">{tx('Загрузка файла…')}</div>}
        {error && <div className="error unity-preview-state">{error}</div>}

        {!loading && !error && isAudio && (
          <div className="unity-preview-audio" ref={audioHostRef} />
        )}

        {!loading && !error && isImage && imageUrl && (
          <div className="unity-preview-image">
            <img src={imageUrl} alt={resolvedPath ?? query} onError={() => setError(tx('Не удалось отобразить изображение'))} />
          </div>
        )}

        {!loading && !error && yamlSummary && (
          <div className="unity-yaml-summary muted">
            <span>{tx('Размер: {0} КБ', Math.max(1, Math.round(yamlSummary.bytes / 1024)))}</span>
            {yamlSummary.gameObjects > 0 && <span>· GameObject: {yamlSummary.gameObjects}</span>}
            {yamlSummary.scripts.length > 0 && <span>· MonoBehaviour GUID: {yamlSummary.scripts.length}</span>}
          </div>
        )}

        {!loading && !error && !isAudio && !isImage && text !== null && (
          <div className="unity-code-wrap">
            <div className="unity-line-nums" aria-hidden="true">
              {lines.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  className={selectedLine === i + 1 ? 'is-selected' : undefined}
                  onClick={() => setSelectedLine(i + 1)}
                  title={`#L${i + 1}`}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <pre className="unity-code-pre"><code ref={codeRef}>{text}</code></pre>
          </div>
        )}
      </div>
    </div>
  )
}
