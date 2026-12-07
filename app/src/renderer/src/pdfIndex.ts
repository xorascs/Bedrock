// Lazy client-side full-text index for PDF attachments (keyed by SHA-256 hash, persisted in IndexedDB).
import type { Vault } from './vault'

const isPdfPath = (path: string) => /\.pdf$/i.test(path)

export type PdfTextEntry = { text: string; linePages: number[] }
export type PdfIndexProgress = { indexed: number; total: number; busy: boolean }

const DB_NAME = 'bedrock-pdf-index'
const STORE = 'texts'
const MAX_PAGES = 300
const LINE_WIDTH = 140

const mem = new Map<string, PdfTextEntry>()
const failed = new Set<string>()
const listeners = new Set<() => void>()
let dbPromise: Promise<IDBDatabase | null> | null = null
let indexing = false
let progress: PdfIndexProgress = { indexed: 0, total: 0, busy: false }

/** Splits extracted per-page PDF text into short searchable lines and maps every line index to its 1-based page number. */
export function buildPdfSearchDoc(pages: string[]): PdfTextEntry {
  const lines: string[] = []
  const linePages: number[] = []
  for (let i = 0; i < pages.length; i++) {
    const pageNum = i + 1
    const rawLines = pages[i].replace(/\r\n?/g, '\n').split('\n')
    for (const raw of rawLines) {
      const cleaned = raw.replace(/\s+/g, ' ').trim()
      if (!cleaned) continue
      if (cleaned.length <= LINE_WIDTH) {
        lines.push(cleaned)
        linePages.push(pageNum)
        continue
      }
      // Wrap long extracted lines on word boundaries so search snippets stay compact.
      let pos = 0
      while (pos < cleaned.length) {
        let end = Math.min(cleaned.length, pos + LINE_WIDTH)
        if (end < cleaned.length) {
          const sp = cleaned.lastIndexOf(' ', end)
          if (sp > pos + 40) end = sp
        }
        const chunk = cleaned.slice(pos, end).trim()
        if (chunk) {
          lines.push(chunk)
          linePages.push(pageNum)
        }
        pos = end + (cleaned[end] === ' ' ? 1 : 0)
      }
    }
  }
  return { text: lines.join('\n'), linePages }
}

export const getIndexedPdf = (hash: string): PdfTextEntry | undefined => mem.get(hash)

export const pdfPageForLine = (hash: string, line: number): number | undefined => mem.get(hash)?.linePages[line]

export const pdfIndexProgress = (): PdfIndexProgress => progress

export function onPdfIndexChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notify() {
  for (const l of listeners) l()
}

/** Stores already-extracted page texts in the memory + IndexedDB cache. */
export function cachePdfPages(hash: string, pages: string[]) {
  const entry = buildPdfSearchDoc(pages)
  mem.set(hash, entry)
  void idbPut(hash, pages)
  notify()
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  if (typeof indexedDB === 'undefined') return (dbPromise = Promise.resolve(null))
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

async function idbGet(hash: string): Promise<string[] | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(hash)
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as string[]) : null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbPut(hash: string, pages: string[]): Promise<void> {
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(pages, hash)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function extractPdfPages(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  // Copy bytes so transferring to the worker doesn't detach the caller's buffer.
  const task = pdfjs.getDocument({ data: bytes.slice() })
  try {
    const pdf = await task.promise
    const count = Math.min(pdf.numPages, MAX_PAGES)
    const pages: string[] = []
    for (let i = 1; i <= count; i++) {
      const p = await pdf.getPage(i)
      const tc = await p.getTextContent()
      const parts: string[] = []
      for (const item of tc.items) {
        if (!('str' in item)) continue
        parts.push(item.str)
        if ('hasEOL' in item && item.hasEOL) parts.push('\n')
        else parts.push(' ')
      }
      pages.push(parts.join(''))
    }
    return pages
  } finally {
    await task.destroy().catch(() => {})
  }
}

/** Lazily hydrates cached PDF texts and indexes any remaining local PDFs in the background, one at a time. */
export function ensurePdfIndex(vault: Vault) {
  if (indexing || typeof window === 'undefined' || !window.bedrock?.readBytes) return
  const pdfs = vault
    .allFiles()
    .filter((f): f is { id: string; path: string; hash: string } => !!f.hash && isPdfPath(f.path) && !vault.isExcluded(f.path))
  const todo = pdfs.filter((f) => !mem.has(f.hash) && !failed.has(f.hash))
  if (!todo.length) return

  indexing = true
  let done = pdfs.length - todo.length
  progress = { indexed: done, total: pdfs.length, busy: true }
  notify()

  void (async () => {
    try {
      for (const f of todo) {
        if (mem.has(f.hash)) {
          done++
          continue
        }
        const cached = await idbGet(f.hash)
        if (cached) {
          mem.set(f.hash, buildPdfSearchDoc(cached))
          done++
          progress = { indexed: done, total: pdfs.length, busy: true }
          notify()
          continue
        }
        try {
          const bytes = await window.bedrock.readBytes(f.path)
          if (!bytes) {
            // Not downloaded locally yet (e.g. Android on-demand attachment): skip without marking failed permanently.
            done++
            progress = { indexed: done, total: pdfs.length, busy: true }
            notify()
            continue
          }
          const pages = await extractPdfPages(bytes)
          mem.set(f.hash, buildPdfSearchDoc(pages))
          await idbPut(f.hash, pages)
        } catch (e) {
          failed.add(f.hash)
          console.warn('Bedrock: PDF text indexing failed', f.path, e)
        }
        done++
        progress = { indexed: done, total: pdfs.length, busy: true }
        notify()
      }
    } finally {
      indexing = false
      progress = { indexed: done, total: pdfs.length, busy: false }
      notify()
    }
  })()
}
