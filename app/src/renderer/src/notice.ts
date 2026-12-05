export type NoticeTone = 'error' | 'info'
export type NoticeItem = { id: number; text: string; tone: NoticeTone }

/** Store for corner toasts (app validation/errors and plugins' api.notice). */
export function createNoticeStore(defaultMs = 5000, errorMs = 7000) {
  let items: NoticeItem[] = []
  let seq = 0
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((l) => l())

  const dismiss = (id: number) => {
    clearTimeout(timers.get(id))
    timers.delete(id)
    const next = items.filter((n) => n.id !== id)
    if (next.length === items.length) return
    items = next
    emit()
  }

  const show = (text: string, tone: NoticeTone = 'error', ms = tone === 'error' ? errorMs : defaultMs) => {
    const id = ++seq
    items = [...items, { id, text, tone }]
    emit()
    const t = setTimeout(() => dismiss(id), ms)
    if (typeof t === 'object' && 'unref' in t) t.unref()
    timers.set(id, t)
    return id
  }

  return {
    show,
    dismiss,
    list: () => items,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  }
}

const store = createNoticeStore()
export const notify = store.show
export const dismissNotice = store.dismiss
export const getNotices = store.list
export const subscribeNotices = store.subscribe
