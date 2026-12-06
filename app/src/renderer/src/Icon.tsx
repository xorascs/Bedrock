import type { IconNode } from 'lucide'
import { createElement } from 'react'

/** A Lucide line icon, drawn in the current text colour. */
export function Icon({ icon, size = 16, className }: { icon: IconNode; size?: number; className?: string }) {
  return (
    <svg className={className ? `icon ${className}` : 'icon'} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icon.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  )
}
