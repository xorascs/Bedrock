import { CircleAlert, Info, X } from 'lucide'
import { useSyncExternalStore } from 'react'
import { Icon } from './Icon'
import { tx } from './i18n.ts'
import { dismissNotice, getNotices, subscribeNotices } from './notice'

/** Corner toasts for app validation/errors and plugins' api.notice(). */
export function Notices() {
  const items = useSyncExternalStore(subscribeNotices, getNotices)
  if (!items.length) return null
  return (
    <div className="notices" aria-live="polite">
      {items.map((n) => (
        <div key={n.id} className={`notice${n.tone === 'error' ? ' is-error' : ''}`} role={n.tone === 'error' ? 'alert' : 'status'}>
          <span className="notice-icon" aria-hidden="true">
            <Icon icon={n.tone === 'error' ? CircleAlert : Info} size={15} />
          </span>
          <span className="notice-text">{n.text}</span>
          <button type="button" className="icon-btn notice-close" title={tx('Закрыть')} aria-label={tx('Закрыть')} onClick={() => dismissNotice(n.id)}>
            <Icon icon={X} size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
