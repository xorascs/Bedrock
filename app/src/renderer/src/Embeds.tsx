import { useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BaseFile, BaseView } from './BaseView'
import { replaceCodeBlock } from './bases/base'
import { CanvasView } from './CanvasView'
import { PdfViewer } from './PdfViewer'
import type { WidgetSpec } from './markdown'
import type { Vault } from './vault'

type Deps = { vault: Vault; open: (target: string) => void; openFile: (id: string) => void }

const mounted = new Set<{ el: HTMLElement; root: Root }>()
// Embeds live in DOM that notes re-render at will: drop the React roots whose element has left the page.
setInterval(() => {
  for (const m of mounted) {
    if (m.el.isConnected) continue
    m.root.unmount()
    mounted.delete(m)
  }
}, 10_000)

/** Renders an embedded base or canvas (![[x.base#View]], ```base, ![[x.canvas]]) into a note. */
export function mountEmbed(el: HTMLElement, spec: WidgetSpec, deps: Deps) {
  const root = createRoot(el)
  mounted.add({ el, root })
  // Clicks inside stay inside: the note around it would otherwise move its cursor or follow links.
  for (const type of ['mousedown', 'click', 'dblclick', 'pointerdown', 'keydown']) el.addEventListener(type, (e) => e.stopPropagation())
  root.render(<Embed el={el} spec={spec} {...deps} />)
}

function Embed({ el, spec, vault, open, openFile }: Deps & { el: HTMLElement; spec: WidgetSpec }) {
  const host = useHostPath(el)
  const id = spec.path ? vault.idByPath(spec.path) : undefined
  const doc = id ? vault.doc(id) : undefined
  if (spec.kind === 'pdf') {
    return <PdfViewer path={spec.path} sub={spec.sub} embedded />
  }
  if (spec.kind === 'canvas') {
    return id && doc ? <div className="canvas-embed"><CanvasView id={id} doc={doc} vault={vault} awareness={vault.client.awareness} open={open} openFile={openFile} embedded /></div> : null
  }
  // `this` in an embedded base is the note it sits in (Obsidian), else the base itself
  if (spec.yaml !== undefined) {
    const hostId = host ? vault.idByPath(host) : undefined
    const setText = hostId
      ? (next: string) => {
          const text = replaceCodeBlock(vault.text(hostId), 'base', spec.yaml!, next)
          if (text !== null) vault.replaceText(hostId, text)
        }
      : undefined
    return <BaseView vault={vault} text={spec.yaml} setText={setText} selfPath={host} embedded open={open} openFile={openFile} />
  }
  return doc ? <BaseFile doc={doc} vault={vault} selfPath={host ?? spec.path} fixedView={spec.view} embedded open={open} openFile={openFile} /> : null
}

/** The note around an embed: the nearest element with data-path (set on the reader / editor root). */
function useHostPath(el: HTMLElement): string | undefined {
  const [path, setPath] = useState<string | undefined>()
  useLayoutEffect(() => {
    const read = () => setPath(el.closest<HTMLElement>('[data-path]')?.dataset.path)
    if (el.isConnected) return read()
    // the widget is built before the note puts it on the page
    const raf = requestAnimationFrame(read)
    return () => cancelAnimationFrame(raf)
  }, [el])
  return path
}
