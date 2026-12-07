// Auto-pauses the WebSocket after `idleMs` (default 5 min) in a hidden browser tab so Cloudflare Durable Objects
// can hibernate and stay well within the Free plan's 13k GB-s daily budget, then reconnects with a fresh ticket on return.

export const DEFAULT_HIDDEN_PAUSE_MS = 5 * 60_000

export type TimerId = ReturnType<typeof setTimeout> | number

export function createVisibilityPauser(opts: {
  idleMs?: number
  onPause: () => void
  onResume: () => void
  setTimer?: (fn: () => void, ms: number) => TimerId
  clearTimer?: (id: TimerId) => void
}) {
  const idleMs = opts.idleMs ?? DEFAULT_HIDDEN_PAUSE_MS
  const setT: (fn: () => void, ms: number) => TimerId = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearT: (id: TimerId) => void = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>))
  let timer: TimerId | null = null
  let paused = false

  return {
    onVisibilityChange(hidden: boolean) {
      if (hidden) {
        if (paused || timer !== null) return
        timer = setT(() => {
          timer = null
          paused = true
          opts.onPause()
        }, idleMs)
      } else {
        if (timer !== null) {
          clearT(timer)
          timer = null
        }
        if (paused) {
          paused = false
          opts.onResume()
        }
      }
    },
    isPaused: () => paused,
    dispose() {
      if (timer !== null) {
        clearT(timer)
        timer = null
      }
    },
  }
}
