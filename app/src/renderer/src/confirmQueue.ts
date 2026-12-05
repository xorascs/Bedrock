export type ConfirmOptions = {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

export type ConfirmRequest = ConfirmOptions & { id: number; resolve: (ok: boolean) => void }

/** FIFO queue of confirmation dialogs so rapid triggers never drop or hang a caller. */
export function createConfirmQueue(onChange: (current: ConfirmRequest | null) => void) {
  const queue: ConfirmRequest[] = []
  let seq = 0
  const emit = () => onChange(queue[0] ?? null)
  return {
    ask(options: ConfirmOptions): Promise<boolean> {
      return new Promise((resolve) => {
        queue.push({ ...options, id: ++seq, resolve })
        if (queue.length === 1) emit()
      })
    },
    answer(ok: boolean) {
      const done = queue.shift()
      if (!done) return
      emit()
      done.resolve(ok)
    },
    current: () => queue[0] ?? null,
  }
}
