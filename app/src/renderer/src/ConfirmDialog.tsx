// Styled confirmation modal for any module: await confirmDialog({ title, message, danger: true }).
import { CircleHelp, Trash2, X } from 'lucide'
import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { type ConfirmOptions, type ConfirmRequest, createConfirmQueue } from './confirmQueue'
import { Icon } from './Icon'
import { useBackHandler } from './mobile'
import { tx } from './i18n.ts'

export type { ConfirmOptions }

let host: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

const queue = createConfirmQueue((current) => {
  if (!current) {
    root?.render(null)
    return
  }
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  root!.render(<ConfirmModal key={current.id} req={current} onAnswer={(ok) => queue.answer(ok)} />)
})

/** Opens a styled confirmation dialog above all views and resolves to true on confirm, false on cancel. */
export const confirmDialog = (options: ConfirmOptions): Promise<boolean> => queue.ask(options)

function ConfirmModal({ req, onAnswer }: { req: ConfirmRequest; onAnswer: (ok: boolean) => void }) {
  useBackHandler(true, () => (onAnswer(false), true))
  const box = useRef<HTMLDivElement>(null)
  const cancelBtn = useRef<HTMLButtonElement>(null)
  const confirmBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // Destructive actions default focus to Cancel to avoid accidental Enter confirmation.
    ;(req.danger ? cancelBtn : confirmBtn).current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onAnswer(false)
        return
      }
      if (e.key === 'Tab') {
        const items = [...(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
        if (!items.length) return
        e.preventDefault()
        e.stopPropagation()
        const i = items.indexOf(document.activeElement as HTMLElement)
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length
        items[next]?.focus()
        return
      }
      if (e.key !== 'Enter' && e.key !== ' ') e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      previous?.focus()
    }
  }, [req, onAnswer])

  const titleId = `confirm-title-${req.id}`
  const msgId = `confirm-msg-${req.id}`

  return (
    <div className="modal-backdrop confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onAnswer(false)}>
      <div
        ref={box}
        className={`modal confirm-dialog${req.danger ? ' is-danger' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={msgId}
      >
        <div className="confirm-body">
          <span className="confirm-icon" aria-hidden="true">
            <Icon icon={req.danger ? Trash2 : CircleHelp} size={18} />
          </span>
          <div className="confirm-copy">
            <h2 id={titleId}>{req.title}</h2>
            <p id={msgId}>{req.message}</p>
          </div>
          <button
            type="button"
            className="icon-btn confirm-close"
            title={tx('Закрыть')}
            aria-label={tx('Закрыть')}
            onClick={() => onAnswer(false)}
          >
            <Icon icon={X} size={15} />
          </button>
        </div>
        <div className="confirm-actions">
          <button ref={cancelBtn} type="button" onClick={() => onAnswer(false)}>
            {req.cancelLabel ?? tx('Отмена')}
          </button>
          <button
            ref={confirmBtn}
            type="button"
            className={req.danger ? 'btn-danger' : 'btn-primary'}
            onClick={() => onAnswer(true)}
          >
            {req.confirmLabel ?? (req.danger ? tx('Удалить') : tx('Подтвердить'))}
          </button>
        </div>
      </div>
    </div>
  )
}
