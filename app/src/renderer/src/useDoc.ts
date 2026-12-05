import { useCallback, useRef, useSyncExternalStore } from 'react'
import type * as Y from 'yjs'

/** Re-renders the component on every change to a shared document (ours or a colleague's). */
export function useDocVersion(doc: Y.Doc) {
  const version = useRef(0)
  const subscribe = useCallback(
    (changed: () => void) => {
      const f = () => {
        version.current++
        changed()
      }
      doc.on('update', f)
      return () => doc.off('update', f)
    },
    [doc],
  )
  return useSyncExternalStore(subscribe, () => version.current)
}
