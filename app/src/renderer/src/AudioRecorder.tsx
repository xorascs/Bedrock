// Audio recorder: records the microphone (MediaRecorder, audio/webm) into an attachment and embeds it at the cursor.
import { Pause, Play } from 'lucide'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AppCtx, Command } from './appContext'
import { Icon } from './Icon'
import { formatDate } from './templates'
import { notify } from './notice'
import './views.css'
import { tx } from './i18n.ts'

let recorder: MediaRecorder | null = null
let startedAt = 0
let pausedAt: number | null = null
let pausedFor = 0 // ms spent paused, left out of the shown time
let latest: AppCtx | null = null // the context of the stop command: the note active when recording ends gets the embed
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l))

async function toggle(ctx: AppCtx) {
  latest = ctx
  if (recorder) return recorder.stop()
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch {
    return void notify(tx('Нет доступа к микрофону'))
  }
  const chunks: Blob[] = []
  const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : undefined
  const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data)
  r.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop())
    recorder = null
    emit()
    const ctx = latest!
    const bytes = new Uint8Array(await new Blob(chunks, { type: r.mimeType || 'audio/webm' }).arrayBuffer())
    const savedPath = await ctx.vault.saveAttachment(tx("Запись {0}.webm", formatDate(new Date(startedAt), 'YYYY-MM-DD HH-mm-ss')), bytes, ctx.activeFile?.path)
    const view = ctx.activeEditor()
    if (!savedPath || !view) return
    const insert = `!${ctx.vault.linkTo(savedPath, ctx.activeFile?.path ?? '')}`
    const at = view.state.selection.main.head
    view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } })
  }
  r.start()
  recorder = r
  startedAt = Date.now()
  pausedAt = null
  pausedFor = 0
  emit()
}

function pause() {
  if (!recorder) return
  if (pausedAt === null) {
    recorder.pause()
    pausedAt = Date.now()
  } else {
    recorder.resume()
    pausedFor += Date.now() - pausedAt
    pausedAt = null
  }
  emit()
}

const elapsed = () => Math.floor(((pausedAt ?? Date.now()) - startedAt - pausedFor) / 1000)

export function audioCommands(ctx: AppCtx): Command[] {
  return [
    { id: 'audio-record', label: recorder ? tx('Остановить запись звука') : tx('Начать запись звука'), run: () => void toggle(ctx) },
    ...(recorder ? [{ id: 'audio-pause', label: pausedAt === null ? tx('Приостановить запись звука') : tx('Продолжить запись звука'), run: pause }] : []),
  ]
}

/** Status bar: a pulsing dot and the time while recording; a click stops it. Renders nothing otherwise. */
export function RecordingIndicator({ ctx }: { ctx: AppCtx }) {
  const active = useSyncExternalStore(subscribe, () => recorder !== null)
  const paused = useSyncExternalStore(subscribe, () => pausedAt !== null)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((t) => t + 1), 1000)
    return () => clearInterval(timer)
  }, [active])
  if (!active) return null
  const s = elapsed()
  return (
    <span className={`rec-indicator${paused ? ' is-paused' : ''}`}>
      <button title={paused ? tx("Продолжить запись") : tx("Приостановить запись")} aria-label={paused ? tx("Продолжить запись") : tx("Приостановить запись")} onClick={pause}><Icon icon={paused ? Play : Pause} size={12} /></button>
      <button title={tx("Остановить запись")} aria-label={tx("Остановить запись")} onClick={() => void toggle(ctx)}>
        <span className="rec-dot" />
        {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
      </button>
    </span>
  )
}
