// Mobile layout, visualViewport keyboard tracking, Android back-button stack, edge swipes and touch helpers.
import { useEffect, useSyncExternalStore } from 'react'

export const MOBILE_MAX_WIDTH = 768
const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`

export const isAndroid = () => typeof window !== 'undefined' && window.bedrock?.platform === 'android'
export const isWeb = () => typeof window !== 'undefined' && window.bedrock?.platform === 'web'
export const isNonDesktop = () => isAndroid() || isWeb()

let media: MediaQueryList | null = null
const getMedia = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? (media ??= window.matchMedia(MOBILE_QUERY)) : null)

const isMobileNow = () => getMedia()?.matches ?? false

function subscribeMobile(listener: () => void) {
  const m = getMedia()
  if (!m) return () => {}
  m.addEventListener('change', listener)
  return () => m.removeEventListener('change', listener)
}

/** True when the viewport is phone-sized (<= 768px); also syncs html.is-mobile and html.is-android for CSS. */
export function useIsMobile(): boolean {
  const mobile = useSyncExternalStore(subscribeMobile, isMobileNow, () => false)
  useEffect(() => {
    document.documentElement.classList.toggle('is-mobile', mobile)
    document.documentElement.classList.toggle('is-android', isAndroid())
    document.documentElement.classList.toggle('is-web', isWeb())
  }, [mobile])
  return mobile
}

// --- visualViewport keyboard tracking ---

let kbOpen = false
const kbListeners = new Set<() => void>()
const notifyKb = (next: boolean) => {
  if (kbOpen === next) return
  kbOpen = next
  document.documentElement.classList.toggle('kb-open', next)
  for (const l of kbListeners) l()
}

/** Tracks the soft keyboard via visualViewport; keeps --vvh synced and toggles html.kb-open. */
export function useKeyboardOpen(): boolean {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let baseline = Math.max(window.innerHeight, vv.height)
    const update = () => {
      if (vv.height > baseline || Math.abs(window.innerHeight - baseline) > 260) {
        // orientation change or initial settle
        if (!document.activeElement?.matches('input, textarea, [contenteditable="true"], .cm-content')) {
          baseline = Math.max(window.innerHeight, vv.height)
        }
      }
      document.documentElement.style.setProperty('--vvh', `${Math.round(vv.height)}px`)
      const focused = !!document.activeElement?.closest?.('input, textarea, [contenteditable="true"], .cm-content')
      const shrunk = baseline - vv.height > 110
      notifyKb(focused && shrunk)
    }
    const onFocus = () => setTimeout(update, 60)
    const onBlur = () => setTimeout(() => {
      if (!document.activeElement?.closest?.('input, textarea, [contenteditable="true"], .cm-content')) notifyKb(false)
      update()
    }, 80)
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    window.addEventListener('focusin', onFocus)
    window.addEventListener('focusout', onBlur)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      window.removeEventListener('focusin', onFocus)
      window.removeEventListener('focusout', onBlur)
    }
  }, [])
  return useSyncExternalStore((l) => (kbListeners.add(l), () => void kbListeners.delete(l)), () => kbOpen, () => false)
}

// --- Android Back button LIFO stack (pure stack so it can be unit-tested) ---

export type BackHandler = () => boolean

export function createBackStack() {
  const stack: BackHandler[] = []
  return {
    push(fn: BackHandler) {
      stack.push(fn)
      return () => {
        const i = stack.lastIndexOf(fn)
        if (i >= 0) stack.splice(i, 1)
      }
    },
    dispatch(): boolean {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]()) return true
      }
      return false
    },
    size: () => stack.length,
  }
}

const backStack = createBackStack()
let backBound = false

/** Registers a LIFO Android Back handler; returns an unsubscribe function. */
export function pushBackHandler(fn: BackHandler): () => void {
  if (!backBound && typeof window !== 'undefined' && window.bedrock?.onBackButton) {
    backBound = true
    window.bedrock.onBackButton(() => {
      if (!backStack.dispatch()) window.bedrock.minimizeApp?.()
    })
  }
  return backStack.push(fn)
}

/** React hook wrapper around pushBackHandler (active only while `enabled` is true). */
export function useBackHandler(enabled: boolean, fn: BackHandler) {
  useEffect(() => (enabled ? pushBackHandler(fn) : undefined), [enabled, fn])
}

// --- Pure edge-swipe gesture classifier ---

export type DrawerSwipe = 'open-left' | 'open-right' | 'close-left' | 'close-right' | null

/** Decides what a horizontal touch swipe should do to mobile drawers. */
export function classifyDrawerSwipe(args: {
  startX: number
  dx: number
  dy: number
  width: number
  leftOpen: boolean
  rightOpen: boolean
  edge?: number
  threshold?: number
}): DrawerSwipe {
  const edge = args.edge ?? 32
  const min = args.threshold ?? 48
  if (Math.abs(args.dx) < min || Math.abs(args.dx) < Math.abs(args.dy) * 1.35) return null
  if (args.leftOpen) return args.dx < -min ? 'close-left' : null
  if (args.rightOpen) return args.dx > min ? 'close-right' : null
  if (args.startX <= edge && args.dx > min) return 'open-left'
  if (args.startX >= args.width - edge && args.dx < -min) return 'open-right'
  return null
}

// --- Pure Markdown line-formatting toggles (for the mobile keyboard toolbar) ---

/** Cycles a line through `# ` → `## ` → `### ` → plain text. */
export function toggleHeadingLine(line: string): string {
  const m = /^(#{1,6})\s+(.*)$/.exec(line)
  if (!m) return `# ${line}`
  if (m[1].length >= 3) return m[2]
  return `${'#'.repeat(m[1].length + 1)} ${m[2]}`
}

/** Cycles a line through `- [ ] ` → `- [x] ` → plain text (preserving indentation). */
export function toggleTaskLine(line: string): string {
  const m = /^(\s*)- \[([ xX])\]\s?(.*)$/.exec(line)
  if (m) return m[2] === ' ' ? `${m[1]}- [x] ${m[3]}` : `${m[1]}${m[3]}`
  const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line)
  if (bullet) return `${bullet[1]}- [ ] ${bullet[2]}`
  const indent = /^(\s*)(.*)$/.exec(line)!
  return `${indent[1]}- [ ] ${indent[2]}`
}

/** Toggles a `- ` bullet prefix on a line (preserving indentation). */
export function toggleBulletLine(line: string): string {
  const m = /^(\s*)[-*+]\s+(.*)$/.exec(line)
  if (m) return `${m[1]}${m[2]}`
  const indent = /^(\s*)(.*)$/.exec(line)!
  return `${indent[1]}- ${indent[2]}`
}

// --- Long-press suppressor (stops the click that follows a touch long-press) ---

let suppressUntil = 0
export const markLongPressHandled = () => {
  suppressUntil = Date.now() + 500
}
export const isLongPressSuppressed = () => Date.now() < suppressUntil

/** Touch long-press recognizer: fires after `delayMs` unless moved > `movePx` or released. */
export function longPressHandlers(onTrigger: (pos: { clientX: number; clientY: number }) => void, delayMs = 480, movePx = 10) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let start: { x: number; y: number } | null = null
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
    start = null
  }
  return {
    onTouchStart(e: { touches: ArrayLike<{ clientX: number; clientY: number }> }) {
      if (e.touches.length !== 1) return cancel()
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY }
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!start) return
        const pos = { clientX: start.x, clientY: start.y }
        cancel()
        markLongPressHandled()
        onTrigger(pos)
      }, delayMs)
    },
    onTouchMove(e: { touches: ArrayLike<{ clientX: number; clientY: number }> }) {
      if (!start || e.touches.length !== 1) return cancel()
      const t = e.touches[0]
      if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > movePx) cancel()
    },
    onTouchEnd: cancel,
    onTouchCancel: cancel,
  }
}

// --- Obsidian mobile compatibility & Android share helpers (pure, unit-tested) ---

/** Computes Obsidian's `Platform` flags for desktop Electron or Android Capacitor. */
export function platformInfo(platform?: string, width = 1024, resourcePathPrefix = 'bedrock-file://vault/') {
  const android = platform === 'android'
  return {
    isDesktop: !android,
    isMobile: android,
    isDesktopApp: !android,
    isMobileApp: android,
    isIosApp: false,
    isAndroidApp: android,
    isPhone: android && width <= MOBILE_MAX_WIDTH,
    isTablet: android && width > MOBILE_MAX_WIDTH,
    isMacOS: platform === 'darwin',
    isWin: !android && (platform === 'win32' || !platform),
    isLinux: platform === 'linux',
    isSafari: false,
    resourcePathPrefix,
  }
}

/** On Android, only Obsidian community plugins declaring `isDesktopOnly: false` are allowed to run. */
export const isCommunityPluginSupported = (manifest: { isDesktopOnly?: boolean } | null | undefined, android: boolean) =>
  !!manifest && (!android || manifest.isDesktopOnly === false)

export type SharedFile = { name: string; mimeType: string; uri: string; size: number }
export type SharedContent = { subject?: string; text?: string; files: SharedFile[] }

/** Derives a safe note title and Markdown body for an Android ACTION_SEND share payload. */
export function formatSharedNote(
  share: { subject?: string; text?: string },
  embedLinks: string[],
  fallbackTitle: string,
): { title: string; body: string } {
  const subject = (share.subject ?? '').trim()
  const rawText = (share.text ?? '').trim()
  const cleanTitle = (s: string) =>
    s
      .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
  const isOnlyUrl = /^https?:\/\/\S+$/i.test(rawText)
  let title = cleanTitle(subject)
  if (!title && isOnlyUrl) {
    try {
      title = cleanTitle(new URL(rawText).hostname.replace(/^www\./, ''))
    } catch {
      title = ''
    }
  }
  if (!title && rawText) title = cleanTitle(rawText.split(/\r?\n/, 1)[0])
  if (!title) title = cleanTitle(fallbackTitle) || 'Note'

  const parts: string[] = []
  if (isOnlyUrl && subject) parts.push(`[${subject.replace(/[[\]]/g, '')}](${rawText})`)
  else if (rawText) parts.push(rawText)
  else if (subject && !embedLinks.length) parts.push(subject)
  if (embedLinks.length) parts.push(embedLinks.join('\n'))
  return { title, body: parts.join('\n\n') }
}

/** Sanitizes the target Inbox path for Android Quick Capture (defaults to `Inbox.md`). */
export function sanitizeInboxPath(raw: string): string {
  const clean = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean || clean.includes('..')) return 'Inbox.md'
  return clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`
}

/** Formats a timestamped bullet entry for Android Quick Capture (matches native SyncWorker output). */
export function formatQuickCaptureEntry(text: string, createdAt: number): string {
  const d = new Date(createdAt)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n')
  if (!lines.length || !lines[0]) return ''
  return [`- ${hh}:${mm} ${lines[0]}`, ...lines.slice(1).map((l) => `  ${l}`)].join('\n')
}
