// Custom Frost-and-slate audio and video player for embeds, AttachmentView, and Canvas cards.
// Keeps the underlying <audio>/<video> element in the DOM without Chromium's native light-mode controls,
// and auto-detects audio-only .webm recordings (videoWidth === 0) so they render as a compact audio bar.
import { createElement, type IconNode, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide'
import { tx } from './i18n.ts'

export const MEDIA_RATES = [1, 1.25, 1.5, 2, 0.75] as const

/** Formats seconds as M:SS or H:MM:SS; never returns NaN/Infinity. */
export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const sec = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** True for .webm URLs (which may be audio-only recordings or video files). */
export function isWebmUrl(url: string): boolean {
  const clean = url.split(/[?#]/, 1)[0]
  return /\.webm$/i.test(clean)
}

/** Readable file title extracted from a bedrock-file:// or http(s) URL, without extension. */
export function mediaTitleFromUrl(url: string): string {
  const clean = url.split(/[?#]/, 1)[0]
  const raw = clean.slice(clean.lastIndexOf('/') + 1)
  if (!raw) return ''
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // keep raw segment if percent-encoding is malformed
  }
  return decoded.replace(/\.[^.]+$/, '')
}

function lucideSvg(icon: IconNode, size = 15, cls = 'icon'): SVGElement {
  return createElement(icon, { class: cls, width: size, height: size, 'stroke-width': 1.9, 'aria-hidden': 'true' })
}

function setButtonIcon(btn: HTMLButtonElement, icon: IconNode, size = 15, cls = 'icon') {
  btn.replaceChildren(lucideSvg(icon, size, cls))
}

/** Builds a themed audio or video player wrapping a real <audio> or <video> element. */
export function createMediaPlayer(url: string, kind: 'audio' | 'video'): HTMLElement {
  const probeWebm = kind === 'video' && isWebmUrl(url)
  let isVideoMode = kind === 'video' && !probeWebm

  const root = document.createElement('div')
  root.className = `bd-media ${isVideoMode ? 'bd-media-video' : 'bd-media-audio'}`
  root.dataset.mediaKind = kind

  const el = document.createElement(kind)
  el.src = url
  el.preload = 'metadata'
  el.controls = false
  el.className = `bd-media-el attachment-${kind}`
  if (el instanceof HTMLVideoElement) el.playsInline = true

  // Video stage (created for video elements; hidden when audio-only, e.g. voice .webm recordings)
  let stage: HTMLDivElement | null = null
  let overlayBtn: HTMLButtonElement | null = null
  if (el instanceof HTMLVideoElement) {
    stage = document.createElement('div')
    stage.className = 'bd-media-stage'
    stage.hidden = !isVideoMode

    overlayBtn = document.createElement('button')
    overlayBtn.type = 'button'
    overlayBtn.className = 'bd-video-overlay'
    overlayBtn.setAttribute('aria-label', tx('Воспроизвести'))
    overlayBtn.append(lucideSvg(Play, 22, 'icon bd-play-glyph'))

    stage.append(el, overlayBtn)
    root.append(stage)
  } else {
    root.append(el)
  }

  // Control bar
  const bar = document.createElement('div')
  bar.className = 'bd-media-bar'

  const playBtn = document.createElement('button')
  playBtn.type = 'button'
  playBtn.className = 'bd-media-play'
  playBtn.title = tx('Воспроизвести')
  playBtn.setAttribute('aria-label', tx('Воспроизвести'))
  setButtonIcon(playBtn, Play, 15, 'icon bd-play-glyph')

  const main = document.createElement('div')
  main.className = 'bd-media-main'

  const meta = document.createElement('div')
  meta.className = 'bd-media-meta'
  const titleText = mediaTitleFromUrl(url)
  const titleEl = document.createElement('span')
  titleEl.className = 'bd-media-title'
  titleEl.textContent = titleText
  if (titleText) titleEl.title = titleText

  const timeEl = document.createElement('span')
  timeEl.className = 'bd-media-time'
  timeEl.textContent = '0:00 / 0:00'
  meta.append(titleEl, timeEl)

  const seek = document.createElement('div')
  seek.className = 'bd-media-seek'
  seek.setAttribute('role', 'slider')
  seek.setAttribute('tabindex', '0')
  seek.setAttribute('aria-label', tx('Перемотка'))
  seek.setAttribute('aria-valuemin', '0')
  seek.setAttribute('aria-valuemax', '0')
  seek.setAttribute('aria-valuenow', '0')

  const rail = document.createElement('div')
  rail.className = 'bd-media-rail'
  const buf = document.createElement('div')
  buf.className = 'bd-media-buf'
  const fill = document.createElement('div')
  fill.className = 'bd-media-fill'
  const thumb = document.createElement('div')
  thumb.className = 'bd-media-thumb'
  rail.append(buf, fill, thumb)
  seek.append(rail)

  main.append(meta, seek)

  // Right-side compact controls: speed, volume, fullscreen
  const actions = document.createElement('div')
  actions.className = 'bd-media-actions'

  let rateIdx = 0
  const rateBtn = document.createElement('button')
  rateBtn.type = 'button'
  rateBtn.className = 'bd-media-rate'
  rateBtn.title = tx('Скорость воспроизведения')
  rateBtn.setAttribute('aria-label', tx('Скорость воспроизведения'))
  rateBtn.textContent = '1×'

  const volWrap = document.createElement('div')
  volWrap.className = 'bd-media-vol'

  const muteBtn = document.createElement('button')
  muteBtn.type = 'button'
  muteBtn.className = 'bd-media-icon'
  muteBtn.title = tx('Без звука')
  muteBtn.setAttribute('aria-label', tx('Без звука'))
  setButtonIcon(muteBtn, Volume2, 15)

  const volTrack = document.createElement('div')
  volTrack.className = 'bd-media-vol-track'
  volTrack.setAttribute('role', 'slider')
  volTrack.setAttribute('tabindex', '0')
  volTrack.setAttribute('aria-label', tx('Громкость'))
  volTrack.setAttribute('aria-valuemin', '0')
  volTrack.setAttribute('aria-valuemax', '100')
  volTrack.setAttribute('aria-valuenow', '100')
  const volRail = document.createElement('div')
  volRail.className = 'bd-media-vol-rail'
  const volFill = document.createElement('div')
  volFill.className = 'bd-media-vol-fill'
  volFill.style.width = '100%'
  volRail.append(volFill)
  volTrack.append(volRail)
  volWrap.append(muteBtn, volTrack)

  const fsBtn = document.createElement('button')
  fsBtn.type = 'button'
  fsBtn.className = 'bd-media-icon bd-media-fs'
  fsBtn.title = tx('На весь экран')
  fsBtn.setAttribute('aria-label', tx('На весь экран'))
  fsBtn.hidden = !isVideoMode
  setButtonIcon(fsBtn, Maximize, 14)

  actions.append(rateBtn, volWrap, fsBtn)
  bar.append(playBtn, main, actions)
  root.append(bar)

  // State helpers
  let draggingSeek = false
  let probingDuration = false
  let probeMutedBefore = false
  let userInteracted = false
  let lastVolume = 1

  const setMode = (videoMode: boolean) => {
    isVideoMode = videoMode
    root.classList.toggle('bd-media-video', videoMode)
    root.classList.toggle('bd-media-audio', !videoMode)
    if (stage) stage.hidden = !videoMode
    fsBtn.hidden = !videoMode
  }

  const knownDuration = () => (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0)

  const renderProgress = (overrideRatio?: number) => {
    const dur = knownDuration()
    const cur = overrideRatio !== undefined && dur > 0 ? overrideRatio * dur : el.currentTime
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0
    fill.style.width = `${pct}%`
    thumb.style.left = `${pct}%`
    timeEl.textContent = dur > 0 ? `${formatMediaTime(cur)} / ${formatMediaTime(dur)}` : formatMediaTime(cur)
    seek.setAttribute('aria-valuemax', String(Math.floor(dur)))
    seek.setAttribute('aria-valuenow', String(Math.floor(cur)))
    if (dur > 0 && el.buffered.length > 0) {
      const end = el.buffered.end(el.buffered.length - 1)
      buf.style.width = `${Math.max(0, Math.min(100, (end / dur) * 100))}%`
    }
  }

  const renderPlayState = () => {
    const playing = !el.paused && !el.ended
    root.classList.toggle('is-playing', playing)
    const label = playing ? tx('Пауза') : tx('Воспроизвести')
    playBtn.title = label
    playBtn.setAttribute('aria-label', label)
    setButtonIcon(playBtn, playing ? Pause : Play, 15, playing ? 'icon' : 'icon bd-play-glyph')
  }

  const renderVolume = () => {
    const level = el.muted ? 0 : el.volume
    volFill.style.width = `${Math.round(level * 100)}%`
    volTrack.setAttribute('aria-valuenow', String(Math.round(level * 100)))
    const icon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2
    const label = level === 0 ? tx('Включить звук') : tx('Без звука')
    muteBtn.title = label
    muteBtn.setAttribute('aria-label', label)
    setButtonIcon(muteBtn, icon, 15)
  }

  const togglePlay = () => {
    userInteracted = true
    if (probingDuration) {
      probingDuration = false
      el.muted = probeMutedBefore
      el.currentTime = 0
    }
    if (el.paused || el.ended) void el.play().catch(() => {})
    else el.pause()
  }

  const toggleFullscreen = () => {
    if (!isVideoMode) return
    if (document.fullscreenElement === root) void document.exitFullscreen().catch(() => {})
    else void root.requestFullscreen?.().catch(() => {})
  }

  // Events
  playBtn.addEventListener('click', togglePlay)
  overlayBtn?.addEventListener('click', (e) => {
    e.stopPropagation()
    togglePlay()
  })
  stage?.addEventListener('click', togglePlay)
  stage?.addEventListener('dblclick', (e) => {
    e.preventDefault()
    toggleFullscreen()
  })

  rateBtn.addEventListener('click', () => {
    rateIdx = (rateIdx + 1) % MEDIA_RATES.length
    const rate = MEDIA_RATES[rateIdx]
    el.playbackRate = rate
    rateBtn.textContent = `${rate}×`
    rateBtn.classList.toggle('is-on', rate !== 1)
  })

  muteBtn.addEventListener('click', () => {
    if (el.muted || el.volume === 0) {
      el.muted = false
      el.volume = lastVolume > 0 ? lastVolume : 1
    } else {
      lastVolume = el.volume
      el.muted = true
    }
    renderVolume()
  })

  fsBtn.addEventListener('click', toggleFullscreen)

  root.addEventListener('fullscreenchange', () => {
    const full = document.fullscreenElement === root
    const label = full ? tx('Выйти из полноэкранного режима') : tx('На весь экран')
    fsBtn.title = label
    fsBtn.setAttribute('aria-label', label)
    setButtonIcon(fsBtn, full ? Minimize : Maximize, 14)
  })

  // Seek scrubbing (pointer + keyboard)
  const ratioFromClientX = (target: HTMLElement, clientX: number) => {
    const rect = target.getBoundingClientRect()
    return rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0
  }

  seek.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    userInteracted = true
    draggingSeek = true
    seek.classList.add('is-dragging')
    seek.setPointerCapture(e.pointerId)
    const ratio = ratioFromClientX(rail, e.clientX)
    const dur = knownDuration()
    if (dur > 0) el.currentTime = ratio * dur
    renderProgress(ratio)
  })
  seek.addEventListener('pointermove', (e) => {
    if (!draggingSeek) return
    const ratio = ratioFromClientX(rail, e.clientX)
    const dur = knownDuration()
    if (dur > 0) el.currentTime = ratio * dur
    renderProgress(ratio)
  })
  const stopSeek = () => {
    if (!draggingSeek) return
    draggingSeek = false
    seek.classList.remove('is-dragging')
    renderProgress()
  }
  seek.addEventListener('pointerup', stopSeek)
  seek.addEventListener('pointercancel', stopSeek)
  seek.addEventListener('keydown', (e) => {
    const dur = knownDuration()
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      togglePlay()
    } else if (dur > 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      el.currentTime = Math.max(0, Math.min(dur, el.currentTime + (e.key === 'ArrowRight' ? 5 : -5)))
      renderProgress()
    } else if (dur > 0 && e.key === 'Home') {
      e.preventDefault()
      el.currentTime = 0
      renderProgress()
    } else if (dur > 0 && e.key === 'End') {
      e.preventDefault()
      el.currentTime = dur
      renderProgress()
    }
  })

  // Volume scrubbing (pointer + keyboard)
  let draggingVol = false
  const applyVol = (clientX: number) => {
    const ratio = ratioFromClientX(volRail, clientX)
    el.muted = ratio === 0
    el.volume = ratio
    if (ratio > 0) lastVolume = ratio
    renderVolume()
  }
  volTrack.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    draggingVol = true
    volTrack.setPointerCapture(e.pointerId)
    applyVol(e.clientX)
  })
  volTrack.addEventListener('pointermove', (e) => {
    if (draggingVol) applyVol(e.clientX)
  })
  volTrack.addEventListener('pointerup', () => (draggingVol = false))
  volTrack.addEventListener('pointercancel', () => (draggingVol = false))
  volTrack.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      el.muted = false
      el.volume = Math.max(0, +(el.volume - 0.1).toFixed(2))
      renderVolume()
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      el.muted = false
      el.volume = Math.min(1, +(el.volume + 0.1).toFixed(2))
      if (el.volume > 0) lastVolume = el.volume
      renderVolume()
    }
  })

  // Media lifecycle events
  el.addEventListener('loadedmetadata', () => {
    if (el instanceof HTMLVideoElement) {
      setMode(el.videoWidth > 0 && el.videoHeight > 0)
    }
    // Chromium MediaRecorder WebM blobs can report duration = Infinity until seeked once.
    if (el.duration === Infinity && !userInteracted && el.paused && !probingDuration) {
      probingDuration = true
      probeMutedBefore = el.muted
      el.muted = true
      el.currentTime = 1e101
      return
    }
    renderProgress()
  })

  el.addEventListener('timeupdate', () => {
    if (probingDuration) {
      probingDuration = false
      el.currentTime = 0
      el.muted = probeMutedBefore
    }
    if (!draggingSeek) renderProgress()
  })

  el.addEventListener('durationchange', () => renderProgress())
  el.addEventListener('progress', () => renderProgress())
  el.addEventListener('play', renderPlayState)
  el.addEventListener('pause', renderPlayState)
  el.addEventListener('ended', () => {
    renderPlayState()
    renderProgress()
  })
  el.addEventListener('volumechange', renderVolume)

  renderVolume()
  return root
}
