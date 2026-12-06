// Android entry: lightweight polyfills for stock Android 8-9 WebViews (Chrome 69+), then the bridge and desktop renderer.
// Avoid top-level await so older WebViews (Chrome < 89) can parse the entry module.
import { createBridge } from './bridge'

function installWebViewPolyfills() {
  if (typeof globalThis === 'undefined') (window as unknown as { globalThis: Window }).globalThis = window
  const g = globalThis as Record<string, unknown>
  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = ((entries: Iterable<readonly [PropertyKey, unknown]>) => {
      const out: Record<PropertyKey, unknown> = {}
      for (const [k, v] of entries) out[k] = v
      return out
    }) as typeof Object.fromEntries
  }
  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = (o: object, k: PropertyKey) => Object.prototype.hasOwnProperty.call(o, k)
  }
  if (typeof (Object as unknown as Record<string, unknown>).groupBy !== 'function') {
    ;(Object as unknown as Record<string, unknown>).groupBy = (items: Iterable<unknown>, fn: (x: unknown, i: number) => PropertyKey) => {
      const out: Record<PropertyKey, unknown[]> = Object.create(null)
      let i = 0
      for (const x of items) {
        const k = fn(x, i++)
        ;(out[k] ?? (out[k] = [])).push(x)
      }
      return out
    }
  }
  if (typeof (Map as unknown as Record<string, unknown>).groupBy !== 'function') {
    ;(Map as unknown as Record<string, unknown>).groupBy = (items: Iterable<unknown>, fn: (x: unknown, i: number) => unknown) => {
      const out = new Map<unknown, unknown[]>()
      let i = 0
      for (const x of items) {
        const k = fn(x, i++)
        let list = out.get(k)
        if (!list) out.set(k, (list = []))
        list.push(x)
      }
      return out
    }
  }
  if (typeof String.prototype.replaceAll !== 'function') {
    String.prototype.replaceAll = function (this: string, search: string | RegExp, repl: string | ((...a: unknown[]) => string)) {
      if (search instanceof RegExp) return this.replace(search, repl as never)
      return this.split(String(search)).join(typeof repl === 'function' ? String(repl(search)) : repl)
    } as typeof String.prototype.replaceAll
  }
  if (typeof String.prototype.matchAll !== 'function') {
    String.prototype.matchAll = function* (this: string, re: RegExp) {
      const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
      let m: RegExpExecArray | null
      while ((m = rx.exec(this)) !== null) {
        yield m
        if (m[0] === '') rx.lastIndex++
      }
    } as typeof String.prototype.matchAll
  }
  if (typeof Array.prototype.at !== 'function') {
    Array.prototype.at = function (this: unknown[], n: number) {
      const i = Math.trunc(n) || 0
      return this[i < 0 ? this.length + i : i]
    }
  }
  if (typeof Array.prototype.findLast !== 'function') {
    Array.prototype.findLast = function (this: unknown[], fn: (v: unknown, i: number, a: unknown[]) => unknown, thisArg?: unknown) {
      for (let i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return this[i]
      return undefined
    } as typeof Array.prototype.findLast
  }
  if (typeof Element !== 'undefined' && typeof Element.prototype.replaceChildren !== 'function') {
    const replaceChildren = function (this: ParentNode, ...nodes: (Node | string)[]) {
      while (this.firstChild) this.removeChild(this.firstChild)
      this.append(...nodes)
    }
    Element.prototype.replaceChildren = replaceChildren
    Document.prototype.replaceChildren = replaceChildren
    DocumentFragment.prototype.replaceChildren = replaceChildren
  }
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function') {
    crypto.randomUUID = (() => {
      const b = crypto.getRandomValues(new Uint8Array(16))
      b[6] = (b[6] & 0x0f) | 0x40
      b[8] = (b[8] & 0x3f) | 0x80
      const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }) as typeof crypto.randomUUID
  }
  if (typeof Promise.allSettled !== 'function') {
    Promise.allSettled = ((promises: Iterable<unknown>) =>
      Promise.all(
        [...promises].map((p) =>
          Promise.resolve(p).then(
            (value) => ({ status: 'fulfilled' as const, value }),
            (reason) => ({ status: 'rejected' as const, reason }),
          ),
        ),
      )) as typeof Promise.allSettled
  }
  if (typeof (Promise as unknown as Record<string, unknown>).withResolvers !== 'function') {
    ;(Promise as unknown as Record<string, unknown>).withResolvers = <T>() => {
      let resolve!: (value: T | PromiseLike<T>) => void
      let reject!: (reason?: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }
  }
  if (typeof g.Iterator === 'undefined') {
    g.Iterator = { prototype: Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) }
  }
  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  }
}

installWebViewPolyfills()

void (async () => {
  window.bedrock = await createBridge()
  // Web links opened via window.open (notes, Reader, Canvas, Bases, Bookmarks, Slides) launch Android Chrome Custom Tabs.
  const nativeOpen = window.open.bind(window)
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : ''
    if (/^https?:\/\//i.test(href)) {
      void window.bedrock.openInBrowser(href).catch(() => {})
      return null
    }
    return nativeOpen(url, target, features)
  }) as typeof window.open

  await import('../../app/src/renderer/src/main.tsx')
})()
