// Audio recorder: records the microphone (MediaRecorder, audio/webm) into an attachment and embeds it at the cursor.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AppCtx, Command } from './appContext'
import { formatDate } from './templates'
import { notify } from './notice'
import './views.css'
import { tx } from './i18n.ts'

let recorder: MediaRecorder | null = null
let startedAt = 0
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
  const r = new MediaRecorder(stream, { mimeType: 'audio/webm' })
  r.ondataavailable = (e) => e.data.size && chunks.push(e.data)
  r.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop())
    recorder = null
    emit()
    const ctx = latest!
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'audio/webm' }).arrayBuffer())
    const name = await ctx.vault.saveAttachment(tx("Запись {0}.webm", formatDate(new Date(startedAt), 'YYYY-MM-DD HH-mm-ss')), bytes)
    const view = ctx.activeEditor()
    if (!name || !view) return
    const at = view.state.selection.main.head
    view.dispatch({ changes: { from: at, insert: `![[${name}]]` }, selection: { anchor: at + name.length + 5 } })
  }
  r.start()
  recorder = r
  startedAt = Date.now()
  emit()
}

export function audioCommands(ctx: AppCtx): Command[] {
  return [{ id: 'audio-record', label: recorder ? tx('Остановить запись звука') : tx('Начать запись звука'), run: () => void toggle(ctx) }]
}

/** Status bar: a pulsing dot and the time while recording; a click stops it. Renders nothing otherwise. */
export function RecordingIndicator({ ctx }: { ctx: AppCtx }) {
  const active = useSyncExternalStore(subscribe, () => recorder !== null)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((t) => t + 1), 1000)
    return () => clearInterval(timer)
  }, [active])
  if (!active) return null
  const s = Math.floor((Date.now() - startedAt) / 1000)
  return (
    <button className="rec-indicator" title={tx("Остановить запись")} onClick={() => void toggle(ctx)}>
      <span className="rec-dot" />
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </button>
  )
}
