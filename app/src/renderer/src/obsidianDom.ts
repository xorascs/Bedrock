// The DOM helpers Obsidian adds to elements and window (createEl, createDiv, addClass, empty, setText…), which
// community plugins call everywhere. Installed once, only when a community plugin runs; existing names are left alone.

export type DomElementInfo = {
  cls?: string | string[]
  text?: string | DocumentFragment
  attr?: Record<string, string | number | boolean | null>
  title?: string
  parent?: Node
  value?: string
  type?: string
  prepend?: boolean
  placeholder?: string
  href?: string
}

/** A new element set up from Obsidian's DomElementInfo (or a class string). */
export function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, o?: DomElementInfo | string, cb?: (el: HTMLElementTagNameMap[K]) => void): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  const info: DomElementInfo = typeof o === 'string' ? { cls: o } : (o ?? {})
  const classes = Array.isArray(info.cls) ? info.cls : info.cls ? info.cls.split(/\s+/) : []
  if (classes.length) el.classList.add(...classes.filter(Boolean))
  if (info.text !== undefined) typeof info.text === 'string' ? (el.textContent = info.text) : el.append(info.text)
  for (const [k, v] of Object.entries(info.attr ?? {})) if (v !== null && v !== false) el.setAttribute(k, v === true ? '' : String(v))
  if (info.title !== undefined) el.title = info.title
  if (info.value !== undefined) (el as unknown as HTMLInputElement).value = info.value
  if (info.type !== undefined) el.setAttribute('type', info.type)
  if (info.placeholder !== undefined) el.setAttribute('placeholder', info.placeholder)
  if (info.href !== undefined) el.setAttribute('href', info.href)
  if (info.parent) info.prepend ? (info.parent as Element).prepend(el) : info.parent.appendChild(el)
  cb?.(el)
  return el
}

let installed = false

export function installObsidianDom() {
  if (installed) return
  installed = true
  const define = (target: object, name: string, value: unknown) => {
    if (!(name in target)) Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false })
  }
  const child = <K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, o?: DomElementInfo | string, cb?: (el: HTMLElementTagNameMap[K]) => void) => {
    const info: DomElementInfo = typeof o === 'string' ? { cls: o } : (o ?? {})
    const el = makeEl(tag, { ...info, parent: undefined }, undefined)
    info.prepend ? (parent as Element).prepend?.(el) : parent.appendChild(el)
    cb?.(el)
    return el
  }

  const node = Node.prototype
  define(node, 'createEl', function (this: Node, tag: keyof HTMLElementTagNameMap, o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) {
    return child(this, tag, o, cb)
  })
  define(node, 'createDiv', function (this: Node, o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) {
    return child(this, 'div', o, cb)
  })
  define(node, 'createSpan', function (this: Node, o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) {
    return child(this, 'span', o, cb)
  })
  define(node, 'createSvg', function (this: Node, tag: string, o?: DomElementInfo | string) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    const info: DomElementInfo = typeof o === 'string' ? { cls: o } : (o ?? {})
    if (info.cls) el.classList.add(...(Array.isArray(info.cls) ? info.cls : info.cls.split(/\s+/)).filter(Boolean))
    for (const [k, v] of Object.entries(info.attr ?? {})) if (v !== null && v !== false) el.setAttribute(k, String(v))
    this.appendChild(el)
    return el
  })
  define(node, 'empty', function (this: Node) {
    while (this.firstChild) this.removeChild(this.firstChild)
  })
  define(node, 'detach', function (this: Node) {
    this.parentNode?.removeChild(this)
  })
  define(node, 'setText', function (this: Node, text: string | DocumentFragment) {
    if (typeof text === 'string') this.textContent = text
    else {
      ;(this as unknown as { empty(): void }).empty()
      this.appendChild(text)
    }
  })
  define(node, 'appendText', function (this: Node, text: string) {
    this.appendChild(document.createTextNode(text))
  })
  define(node, 'instanceOf', function (this: Node, type: abstract new (...args: never[]) => unknown) {
    return this instanceof type
  })
  define(node, 'indexOf', function (this: Node, other: Node) {
    return Array.prototype.indexOf.call(this.childNodes, other)
  })
  define(node, 'insertAfter', function (this: Node, other: Node, ref: Node | null) {
    return this.insertBefore(other, ref ? ref.nextSibling : this.firstChild)
  })
  define(node, 'onNodeInserted', function (this: Node, cb: () => void, once?: boolean) {
    let stopped = false
    if (this.isConnected) queueMicrotask(() => !stopped && cb())
    if (once && this.isConnected) return () => { stopped = true }
    const obs = new MutationObserver(() => {
      if (!stopped && this.isConnected) {
        cb()
        if (once) obs.disconnect()
      }
    })
    obs.observe(document.body, { childList: true, subtree: true })
    return () => {
      stopped = true
      obs.disconnect()
    }
  })
  define(node, 'doc', document)
  define(node, 'win', window)

  const el = Element.prototype
  define(el, 'addClass', function (this: Element, ...cls: string[]) {
    this.classList.add(...cls.flatMap((c) => c.split(/\s+/)).filter(Boolean))
  })
  define(el, 'addClasses', function (this: Element, cls: string[]) {
    this.classList.add(...cls.filter(Boolean))
  })
  define(el, 'removeClass', function (this: Element, ...cls: string[]) {
    this.classList.remove(...cls.flatMap((c) => c.split(/\s+/)).filter(Boolean))
  })
  define(el, 'removeClasses', function (this: Element, cls: string[]) {
    this.classList.remove(...cls)
  })
  define(el, 'toggleClass', function (this: Element, cls: string | string[], on: boolean) {
    for (const c of Array.isArray(cls) ? cls : [cls]) this.classList.toggle(c, on)
  })
  define(el, 'hasClass', function (this: Element, cls: string) {
    return this.classList.contains(cls)
  })
  define(el, 'setAttr', function (this: Element, name: string, value: string | number | boolean | null) {
    if (value === null || value === false) this.removeAttribute(name)
    else this.setAttribute(name, value === true ? '' : String(value))
  })
  define(el, 'setAttrs', function (this: Element & { setAttr(n: string, v: unknown): void }, attrs: Record<string, string | number | boolean | null>) {
    for (const [k, v] of Object.entries(attrs)) this.setAttr(k, v)
  })
  define(el, 'getAttr', function (this: Element, name: string) {
    return this.getAttribute(name)
  })
  define(el, 'getText', function (this: Element) {
    return this.textContent ?? ''
  })
  define(el, 'find', function (this: Element, selector: string) {
    return this.querySelector(selector)
  })
  define(el, 'findAll', function (this: Element, selector: string) {
    return [...this.querySelectorAll(selector)]
  })
  define(el, 'findAllSelf', function (this: Element, selector: string) {
    return [...(this.matches(selector) ? [this] : []), ...this.querySelectorAll(selector)]
  })
  define(el, 'matchParent', function (this: Element, selector: string, last?: Element) {
    for (let e: Element | null = this; e && e !== last; e = e.parentElement) if (e.matches(selector)) return e
    return null
  })
  define(el, 'getCssPropertyValue', function (this: Element, property: string) {
    return getComputedStyle(this).getPropertyValue(property)
  })
  define(el, 'isShown', function (this: HTMLElement) {
    return !!this.offsetParent
  })
  define(el, 'setCssStyles', function (this: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
    Object.assign(this.style, styles)
  })
  define(el, 'setCssProps', function (this: HTMLElement, props: Record<string, string>) {
    for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v)
  })
  define(el, 'show', function (this: HTMLElement) {
    this.style.display = ''
  })
  define(el, 'hide', function (this: HTMLElement) {
    this.style.display = 'none'
  })
  define(el, 'toggle', function (this: HTMLElement, show: boolean) {
    this.style.display = show ? '' : 'none'
  })
  define(el, 'toggleVisibility', function (this: HTMLElement, visible: boolean) {
    this.style.visibility = visible ? '' : 'hidden'
  })
  define(el, 'onClickEvent', function (this: HTMLElement, listener: (e: MouseEvent) => void, options?: AddEventListenerOptions) {
    this.addEventListener('click', listener, options)
    this.addEventListener('auxclick', listener, options)
  })
  // el.on('click', '.selector', handler): delegated events, removable with el.off
  const delegated = new WeakMap<Element, Map<unknown, EventListener>>()
  define(el, 'on', function (this: Element, type: string, selector: string, listener: (e: Event, target: Element) => void, options?: AddEventListenerOptions) {
    const wrapped: EventListener = (e) => {
      const target = (e.target as Element | null)?.closest?.(selector)
      if (target && this.contains(target)) listener(e, target)
    }
    if (!delegated.has(this)) delegated.set(this, new Map())
    delegated.get(this)!.set(listener, wrapped)
    this.addEventListener(type, wrapped, options)
  })
  define(el, 'off', function (this: Element, type: string, _selector: string, listener: unknown, options?: EventListenerOptions) {
    const wrapped = delegated.get(this)?.get(listener)
    if (wrapped) this.removeEventListener(type, wrapped, options)
  })
  define(el, 'trigger', function (this: Element, type: string) {
    this.dispatchEvent(new Event(type))
  })

  const frag = DocumentFragment.prototype
  define(frag, 'find', function (this: DocumentFragment, selector: string) {
    return this.querySelector(selector)
  })
  define(frag, 'findAll', function (this: DocumentFragment, selector: string) {
    return [...this.querySelectorAll(selector)]
  })

  const w = window as unknown as Record<string, unknown>
  define(w, 'createEl', (tag: keyof HTMLElementTagNameMap, o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) => makeEl(tag, o, cb))
  define(w, 'createDiv', (o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) => makeEl('div', o, cb))
  define(w, 'createSpan', (o?: DomElementInfo | string, cb?: (el: HTMLElement) => void) => makeEl('span', o, cb))
  define(w, 'createFragment', (cb?: (f: DocumentFragment) => void) => {
    const f = document.createDocumentFragment()
    cb?.(f)
    return f
  })
  define(w, 'activeDocument', document)
  define(w, 'activeWindow', window)
  define(w, 'sleep', (ms: number) => new Promise((r) => setTimeout(r, ms)))
  define(w, 'nextFrame', () => new Promise((r) => requestAnimationFrame(() => r(undefined))))
  define(w, 'ajax', () => {
    throw new Error('ajax() is not available: use requestUrl()')
  })

  const arr = Array.prototype as unknown as Record<string, unknown>
  define(arr, 'contains', function (this: unknown[], x: unknown) {
    return this.includes(x)
  })
  define(arr, 'first', function (this: unknown[]) {
    return this[0]
  })
  define(arr, 'last', function (this: unknown[]) {
    return this[this.length - 1]
  })
  define(arr, 'remove', function (this: unknown[], x: unknown) {
    const i = this.indexOf(x)
    if (i >= 0) this.splice(i, 1)
  })
  define(arr, 'unique', function (this: unknown[]) {
    return [...new Set(this)]
  })
  define(arr, 'shuffle', function (this: unknown[]) {
    for (let i = this.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[this[i], this[j]] = [this[j], this[i]]
    }
    return this
  })
  define(String.prototype, 'contains', function (this: string, x: string) {
    return this.includes(x)
  })
  define(Math, 'clamp', (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)))
  define(Math, 'square', (v: number) => v * v)
  define(Object, 'isEmpty', (o: object) => Object.keys(o).length === 0)
  define(Object, 'each', (o: Record<string, unknown>, cb: (v: unknown, k: string) => unknown) => {
    for (const [k, v] of Object.entries(o)) if (cb(v, k) === false) return false
    return true
  })
}
