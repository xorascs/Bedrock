// Android emulator end-to-end test via ADB + CDP against a real local `wrangler dev` server and Desktop SyncClient peer.
// Run after building a dev APK (`BEDROCK_DEV=1 npx cap sync android && gradlew assembleDebug`) with an emulator booted:
//   node mobile/test/e2e-android.mjs [--skip-large] [--screenshots <dir>]
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import * as Y from 'yjs'
import { SyncClient } from '../../shared/sync-client.ts'

const ADB = process.platform === 'win32' ? `${process.env.LOCALAPPDATA}\\Android\\Sdk\\platform-tools\\adb.exe` : 'adb'
const PORT = 8794
const LOCAL_BASE = `http://127.0.0.1:${PORT}`
const EMU_BASE = `http://10.0.2.2:${PORT}`
const VAULT = 'e2e'
const PHONE_KEY = 'p'.repeat(40)
const DESKTOP_KEY = 'd'.repeat(40)
const serverDir = fileURLToPath(new URL('../../server', import.meta.url))
const wrangler = fileURLToPath(new URL('../../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const sha = (x) => createHash('sha256').update(x).digest('hex')

const args = process.argv.slice(2)
const skipLarge = args.includes('--skip-large')
const shotIdx = args.indexOf('--screenshots')
const shotDir = shotIdx >= 0 ? args[shotIdx + 1] : null

const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const shot = (name) => {
  if (!shotDir) return
  const buf = execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 16 * 1024 * 1024 })
  writeFileSync(join(shotDir, name), buf)
}

async function startServer() {
  const vars = [
    `USER_Phone:${sha(PHONE_KEY)}`,
    `USER_Desktop:${sha(DESKTOP_KEY)}`,
    'DEV:',
    'TIMEZONE:Europe/Moscow',
  ].flatMap((v) => ['--var', v])
  const proc = spawn(
    process.execPath,
    [wrangler, 'dev', '--port', String(PORT), '--ip', '0.0.0.0', '--persist-to', mkdtempSync(join(tmpdir(), 'bedrock-mob-e2e-')), ...vars],
    { cwd: serverDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: 'ignore' },
  )
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${LOCAL_BASE}/`)).status === 404) return proc
    } catch {}
    await sleep(500)
  }
  await stopServer(proc)
  throw new Error('wrangler dev did not start')
}

async function stopServer(proc) {
  if (!proc || proc.exitCode !== null) return
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  else proc.kill('SIGTERM')
  await exited
}

async function until(what, check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await check()) return
    await sleep(200)
  }
  assert.ok(await check(), `timed out waiting for: ${what}`)
}

async function connectCdp(port = 9336) {
  let pid = ''
  for (let i = 0; i < 40; i++) {
    try {
      pid = adb('shell', 'pidof', 'app.bedrock').split(/\s+/)[0]
      if (pid) break
    } catch {}
    await sleep(400)
  }
  if (!pid) throw new Error('app.bedrock is not running')
  adb('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`)
  let target
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      target = list.find((t) => t.type === 'page' && /localhost/.test(t.url)) ?? list[0]
      if (target?.webSocketDebuggerUrl) break
    } catch {}
    await sleep(300)
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('No WebView CDP target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let seq = 0
  const pending = new Map()
  const errors = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push((msg.params?.exceptionDetails?.text ?? '') + ': ' + (msg.params?.exceptionDetails?.exception?.description ?? ''))
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  const evalJs = async (expression) => {
    try {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result?.value
    } catch (e) {
      if (!/Promise was collected/.test(String(e))) throw e
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result?.value
    }
  }
  const insertText = (text) => send('Input.insertText', { text })
  return { ws, evalJs, insertText, errors, pid }
}

async function ticketUrl(base, vault, key) {
  const res = await fetch(`${base}/v/${vault}/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${key}` } })
  assert.equal(res.status, 200, `ticket failed: ${res.status}`)
  const { ticket } = await res.json()
  return `${base.replace(/^http/, 'ws')}/v/${vault}?ticket=${encodeURIComponent(ticket)}`
}

// 1x1 valid PNG generator (different colour per byte so hashes differ cleanly)
function tinyPng(byte) {
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, byte, 1, 2, 3, 4, 5, 6, 7])
}

const server = await startServer()
const desktopMeta = new Y.Doc()
const desktopFiles = desktopMeta.getMap('files')
const desktopDocs = new Map()
const desktop = new SyncClient(() => ticketUrl(LOCAL_BASE, VAULT, DESKTOP_KEY), desktopMeta)
let cdp = null

const ensureOnlineNet = () => {
  try {
    adb('shell', 'svc', 'wifi', 'enable')
    adb('shell', 'svc', 'data', 'enable')
  } catch {}
}

try {
  ensureOnlineNet()
  // Allow LAN access on Android 17+ so the system dialog does not block automated tests
  try { adb('shell', 'pm', 'grant', 'app.bedrock', 'android.permission.ACCESS_LOCAL_NETWORK') } catch {}

  desktop.connect()
  await until('desktop peer online', () => desktop.status === 'online')
  console.log('1. SERVER & DESKTOP PEER: online')

  // Start clean Android session (portrait, screen awake)
  try {
    adb('shell', 'settings', 'put', 'system', 'user_rotation', '0')
    adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1')
    adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
    adb('shell', 'wm', 'dismiss-keyguard')
  } catch {}
  adb('shell', 'pm', 'clear', 'app.bedrock')
  try { adb('shell', 'pm', 'grant', 'app.bedrock', 'android.permission.ACCESS_LOCAL_NETWORK') } catch {}
  adb('shell', 'am', 'start', '-n', 'app.bedrock/.MainActivity')
  await sleep(3000)
  cdp = await connectCdp()

  // --- Scenario 1: Sign-in & Ticket Auth (reject wrong key, accept right key) ---
  await until('setup form ready', () => cdp.evalJs(`!!document.querySelector('.setup')`))
  await cdp.evalJs(`(async () => {
    await window.bedrock.setConfig({ vaultPath: 'Память приложения', serverUrl: '${EMU_BASE}', vaultId: '${VAULT}', userName: 'Phone', accessKey: '${'x'.repeat(40)}' })
    location.reload()
  })()`)
  cdp.ws.close()
  await sleep(2500)
  cdp = await connectCdp()
  const badCheck = await cdp.evalJs(`window.bedrock.checkServer()`)
  assert.equal(typeof badCheck, 'string', `wrong key must fail, got: ${JSON.stringify(badCheck)}`)

  await cdp.evalJs(`(async () => {
    await window.bedrock.setConfig({ vaultPath: 'Память приложения', serverUrl: '${EMU_BASE}', vaultId: '${VAULT}', userName: 'Phone', accessKey: '${PHONE_KEY}' })
    location.reload()
  })()`)
  cdp.ws.close()
  await sleep(3000)
  cdp = await connectCdp()

  await until('android online', () => cdp.evalJs(`!!document.querySelector('.mobile-status-dot.online, .status.online')`))
  const who = await cdp.evalJs(`window.bedrock.checkServer()`)
  assert.deepEqual({ name: who.name, readOnly: who.readOnly }, { name: 'Phone', readOnly: false })
  console.log('2. SIGN-IN & TICKET AUTH: passed (wrong key rejected, valid key online as Phone)')

  // --- Scenario 2: Two-way sync Desktop <-> Android ---
  const dNote = new Y.Doc()
  desktop.addDoc('desk-1', dNote)
  dNote.getText('text').insert(0, '# From Desktop\nInitial content')
  desktopFiles.set('desk-1', { path: 'FromDesktop.md' })

  const sharedDoc = new Y.Doc()
  desktop.addDoc('shared-1', sharedDoc)
  sharedDoc.getText('text').insert(0, 'Line A\nLine B\nLine C')
  desktopFiles.set('shared-1', { path: 'Shared.md' })
  desktop.flush()

  await until('android receives desktop notes', async () => {
    const a = await cdp.evalJs(`window.bedrock.read('FromDesktop.md')`)
    const b = await cdp.evalJs(`window.bedrock.read('Shared.md')`)
    return a === '# From Desktop\nInitial content' && b === 'Line A\nLine B\nLine C'
  }, 25_000)

  // Create a note on Android via UI + CodeMirror and verify it reaches Desktop
  await cdp.evalJs(`(async () => {
    document.querySelector('.ribbon button[title*="Новая заметка"]')?.click()
    await new Promise(r => setTimeout(r, 400))
    const title = document.querySelector('.inline-title')
    title.focus()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(title, 'FromPhone')
    title.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    title.blur()
    await new Promise(r => setTimeout(r, 300))
    const cm = document.querySelector('.cm-content')
    cm.focus()
    const r = document.createRange(); r.selectNodeContents(cm); r.collapse(false)
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r)
  })()`)
  await cdp.insertText('# Hello from Android\nTyped on phone')

  let phoneDocId = ''
  await until('desktop receives phone note', () => {
    for (const [id, entry] of desktopFiles.entries()) {
      if (entry.path === 'FromPhone.md') {
        phoneDocId = id
        if (!desktopDocs.has(id)) {
          const d = new Y.Doc()
          desktop.addDoc(id, d)
          desktopDocs.set(id, d)
        }
        return desktopDocs.get(id).getText('text').toString().includes('Typed on phone')
      }
    }
    return false
  })
  assert.ok(phoneDocId)
  console.log('3. TWO-WAY SYNC: passed (FromDesktop.md -> Android, FromPhone.md -> Desktop)')

  // --- Scenario 3: Offline -> Online & Concurrent CRDT Conflict Merge ---
  // Open Shared.md on Android first
  await cdp.evalJs(`(async () => {
    document.querySelector('.mobile-header button[aria-label="Левая панель"]')?.click()
    await new Promise(r => setTimeout(r, 350))
    const row = [...document.querySelectorAll('.tree-row')].find(r => r.textContent?.trim() === 'Shared')
    row?.click()
    await new Promise(r => setTimeout(r, 400))
  })()`)
  await until('Shared.md open in editor', () => cdp.evalJs(`document.querySelector('.cm-content')?.textContent?.includes('Line B')`))

  // Cut network on emulator
  adb('shell', 'svc', 'wifi', 'disable')
  adb('shell', 'svc', 'data', 'disable')
  await until('android offline', () => cdp.evalJs(`!document.querySelector('.mobile-status-dot.online, .status.online')`), 25_000)

  // Concurrent edit #1 (Desktop inserts header at start of Shared.md)
  sharedDoc.getText('text').insert(0, 'Desktop offline header\n')
  desktop.flush()

  // Concurrent edit #2 (Android appends line at end of Shared.md AND creates OfflineNote.md)
  await cdp.evalJs(`(() => {
    const cm = document.querySelector('.cm-content')
    cm.focus()
    const range = document.createRange()
    range.selectNodeContents(cm)
    range.collapse(false)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })()`)
  await cdp.insertText('\nPhone offline line')
  await sleep(400)
  await cdp.evalJs(`(async () => {
    document.querySelector('.ribbon button[title*="Новая заметка"]')?.click()
    await new Promise(r => setTimeout(r, 400))
    const title = document.querySelector('.inline-title')
    title.focus()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(title, 'OfflineNote')
    title.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100))
    title.blur()
    await new Promise(r => setTimeout(r, 300))
    const cm2 = document.querySelector('.cm-content')
    cm2.focus()
    const r2 = document.createRange(); r2.selectNodeContents(cm2); r2.collapse(false)
    const s2 = window.getSelection(); s2.removeAllRanges(); s2.addRange(r2)
  })()`)
  await cdp.insertText('Created while offline')

  // Reconnect network
  ensureOnlineNet()
  await until('android back online', () => cdp.evalJs(`!!document.querySelector('.mobile-status-dot.online, .status.online')`), 45_000)

  await until('CRDT conflict merged cleanly on Desktop and Android', async () => {
    const dText = sharedDoc.getText('text').toString()
    const pText = await cdp.evalJs(`window.bedrock.read('Shared.md')`)
    const hasOffline = [...desktopFiles.values()].some((e) => e.path === 'OfflineNote.md')
    return (
      hasOffline &&
      dText.includes('Desktop offline header') &&
      dText.includes('Phone offline line') &&
      pText?.includes('Desktop offline header') &&
      pText?.includes('Phone offline line')
    )
  }, 25_000)
  // Verify no conflict copy was created
  const allShared = [...desktopFiles.values()].filter((e) => e.path.startsWith('Shared'))
  assert.equal(allShared.length, 1, `unexpected conflict copies: ${JSON.stringify(allShared)}`)
  console.log('4. OFFLINE -> ONLINE & CRDT MERGE: passed (both concurrent edits merged, 0 conflict copies, OfflineNote.md synced)')

  // --- Scenario 4: Attachments both ways ---
  // Emulator may reconnect on cellular before Wi-Fi finishes associating after Scenario 3's net cut: download regardless of transport.
  await cdp.evalJs(`window.bedrock.setPrefs({ attachments: 'all' })`)
  const deskPng = tinyPng(42)
  const deskHash = sha(deskPng)
  const putRes = await fetch(`${LOCAL_BASE}/v/${VAULT}/blob/${deskHash}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${DESKTOP_KEY}` },
    body: deskPng,
  })
  assert.ok(putRes.ok, `blob upload failed: ${putRes.status}`)
  desktopFiles.set('att-desk', { path: 'desktop-pic.png', hash: deskHash, size: deskPng.length })

  await until('android downloaded desktop attachment', async () => {
    const info = await cdp.evalJs(`window.bedrock.fileInfo('desktop-pic.png')`)
    return info?.hash === deskHash && info?.size === deskPng.length
  }, 25_000)

  // Android -> Desktop attachment via real paste event into CodeMirror editor!
  const phonePng = tinyPng(99)
  const phoneHash = sha(phonePng)
  await cdp.evalJs(`(async () => {
    const cm = document.querySelector('.cm-content')
    cm?.focus()
    const bytes = new Uint8Array(${JSON.stringify([...phonePng])})
    const file = new File([bytes], 'phone-pic.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
    cm?.dispatchEvent(ev)
  })()`)

  let phoneAttEntry = null
  await until('desktop receives phone attachment entry + blob on server', async () => {
    for (const e of desktopFiles.values()) {
      if (e.path.endsWith('phone-pic.png') && e.hash === phoneHash) {
        phoneAttEntry = e
        const r = await fetch(`${LOCAL_BASE}/v/${VAULT}/blob/${phoneHash}`, { headers: { Authorization: `Bearer ${DESKTOP_KEY}` } })
        if (r.status === 200) {
          const got = new Uint8Array(await r.arrayBuffer())
          return sha(got) === phoneHash && got.length === phonePng.length
        }
      }
    }
    return false
  }, 25_000)
  assert.ok(phoneAttEntry)
  console.log('5. ATTACHMENTS BOTH WAYS: passed (desktop-pic.png -> Android, phone-pic.png -> Desktop, SHA-256 verified)')

  // --- Scenario 5: Screen Rotation (Portrait -> Landscape -> Portrait) ---
  await cdp.evalJs(`document.activeElement?.blur?.()`)
  await sleep(300)
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '1')
  await until('landscape rotation applied', () => cdp.evalJs(`window.innerWidth > window.innerHeight`), 8_000)
  const land = await cdp.evalJs(`({ w: window.innerWidth, h: window.innerHeight, hasApp: !!document.querySelector('.app'), text: document.querySelector('.cm-content')?.textContent?.slice(0, 40) })`)
  assert.ok(land.w > land.h && land.hasApp, `landscape check failed: ${JSON.stringify(land)}`)
  shot('e2e_landscape.png')
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '0')
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1')
  await until('portrait rotation restored', () => cdp.evalJs(`screen.height > screen.width && window.innerWidth < 600`), 8_000)
  const port = await cdp.evalJs(`({ w: window.innerWidth, h: window.innerHeight, sw: screen.width, sh: screen.height })`)
  assert.ok(port.sh > port.sw && port.w < 600, `portrait restore failed: ${JSON.stringify(port)}`)
  console.log(`6. SCREEN ROTATION: passed (${land.w}x${land.h} landscape -> ${port.w}x${port.h} portrait)`)

  // --- Scenario 6: System Process Death (writeState recovery) ---
  // Open Shared.md again, go offline, edit, background (KEYCODE_HOME -> pause -> writeState), force-stop!
  await cdp.evalJs(`(async () => {
    document.querySelector('.mobile-header button[aria-label="Левая панель"]')?.click()
    await new Promise(r => setTimeout(r, 350))
    const row = [...document.querySelectorAll('.tree-row')].find(r => r.textContent?.trim() === 'Shared')
    row?.click()
    await new Promise(r => setTimeout(r, 400))
  })()`)
  await until('Shared.md open before offline kill', () => cdp.evalJs(`document.querySelector('.cm-content')?.textContent?.includes('Line B')`))
  adb('shell', 'svc', 'wifi', 'disable')
  adb('shell', 'svc', 'data', 'disable')
  await until('android offline before kill', () => cdp.evalJs(`!document.querySelector('.mobile-status-dot.online, .status.online')`), 25_000)

  await cdp.evalJs(`(() => {
    const cm = document.querySelector('.cm-content')
    cm.focus()
    const r = document.createRange(); r.selectNodeContents(cm); r.collapse(false)
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r)
  })()`)
  await cdp.insertText('\nSurvives process kill')
  await until('offline edit visible in editor before kill', () => cdp.evalJs(`document.querySelector('.cm-content')?.textContent?.includes('Survives process kill')`), 5_000)
  await sleep(300)
  // Send to background (triggers Capacitor pause -> saveAll + writeState), then force-stop process!
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await sleep(1500)
  cdp.ws.close()
  adb('shell', 'am', 'force-stop', 'app.bedrock')
  await sleep(800)

  // Relaunch STILL offline and verify offline edit survived process death
  adb('shell', 'am', 'start', '-n', 'app.bedrock/.MainActivity')
  await sleep(3500)
  cdp = await connectCdp()
  await until('app mounted after process kill', () => cdp.evalJs(`!!document.querySelector('.app')`))
  await until('edit survived process death and flushed to disk', async () => {
    const survived = await cdp.evalJs(`window.bedrock.read('Shared.md')`)
    return !!survived?.includes('Survives process kill')
  }, 5_000)

  // Reconnect network and confirm survived edit syncs to Desktop!
  ensureOnlineNet()
  await until('survived edit reached Desktop after relaunch', () => sharedDoc.getText('text').toString().includes('Survives process kill'), 30_000)
  console.log('7. PROCESS DEATH RECOVERY: passed (offline edit survived am force-stop & synced on relaunch)')

  // --- Scenario 7b: ACTION_SEND binary image/png via content:// FileProvider URI ---
  const sharePng = tinyPng(77)
  const shareHash = sha(sharePng)
  const shareTmpDir = mkdtempSync(join(tmpdir(), 'bedrock-share-'))
  const shareLocal = join(shareTmpDir, 'bedrock-share-e2e.png')
  writeFileSync(shareLocal, sharePng)
  adb('push', shareLocal, '/data/local/tmp/bedrock-share-e2e.png')
  adb('shell', 'run-as', 'app.bedrock', 'cp', '/data/local/tmp/bedrock-share-e2e.png', 'cache/bedrock-share-e2e.png')
  const contentUri = 'content://app.bedrock.fileprovider/my_cache_images/bedrock-share-e2e.png'
  adb('shell', 'am', 'start', '-a', 'android.intent.action.SEND', '-t', 'image/png', '--eu', 'android.intent.extra.STREAM', contentUri, '--grant-read-uri-permission', '-n', 'app.bedrock/.MainActivity')
  await until('ShareDialog opened for shared PNG', () => cdp.evalJs(`document.querySelector('.share-dialog')?.textContent?.includes('bedrock-share-e2e.png')`), 15_000)
  await cdp.evalJs(`document.querySelector('.share-dialog button[type="submit"]')?.click()`)
  await until('shared PNG saved to vault and synced to Desktop with matching SHA-256', async () => {
    for (const e of desktopFiles.values()) {
      if (e.path.includes('bedrock-share-e2e.png') && e.hash === shareHash) {
        const r = await fetch(`${LOCAL_BASE}/v/${VAULT}/blob/${shareHash}`, { headers: { Authorization: `Bearer ${DESKTOP_KEY}` } })
        if (r.status === 200) {
          const got = new Uint8Array(await r.arrayBuffer())
          return sha(got) === shareHash && got.length === sharePng.length
        }
      }
    }
    return false
  }, 25_000)
  try {
    adb('shell', 'rm', '-f', '/data/local/tmp/bedrock-share-e2e.png')
    adb('shell', 'run-as', 'app.bedrock', 'rm', '-f', 'cache/bedrock-share-e2e.png')
  } catch {}
  console.log('8. ACTION_SEND IMAGE/PNG: passed (content:// FileProvider PNG -> ShareDialog -> synced to Desktop, SHA-256 verified)')

  // --- Scenario 8: Large Vault (1000 notes) virtualization + PSS check ---
  if (!skipLarge) {
    const activeId = await cdp.evalJs(`(async () => (await window.bedrock.listVaults()).find(v => v.active)?.id)()`)
    // Seed 1000 notes directly into app storage (2 folders x 500 notes) in one fast shell command
    adb(
      'shell',
      `run-as app.bedrock sh -c "mkdir -p files/vaults/${activeId}/files/BigA files/vaults/${activeId}/files/BigB && i=0; while [ \\$i -lt 500 ]; do printf '# Note A %d\\nBody text\\n' \\$i > files/vaults/${activeId}/files/BigA/a\\$i.md; printf '# Note B %d\\nBody text\\n' \\$i > files/vaults/${activeId}/files/BigB/b\\$i.md; i=\\$((i+1)); done"`,
    )
    // Rebuild vault cache via Command Palette ("Перестроить кэш хранилища")
    await cdp.evalJs(`(async () => {
      document.querySelector('.ribbon button[title*="Команды"]')?.click()
      await new Promise(r => setTimeout(r, 300))
      const input = document.querySelector('.palette input')
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      set.call(input, 'Перестроить')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 250))
      ;[...document.querySelectorAll('.palette li')].find(l => l.textContent?.includes('Перестроить'))?.click()
    })()`)
    await until('1000 notes indexed', async () => (await cdp.evalJs(`(async () => (await window.bedrock.list()).length)()`)) >= 1000, 30_000)
    await sleep(1500)

    // Open left drawer: BigA and BigB must start collapsed; expanding BigA (500 rows) must virtualize DOM!
    const treeStats = await cdp.evalJs(`(async () => {
      document.querySelector('.mobile-header button[aria-label="Левая панель"]')?.click()
      await new Promise(r => setTimeout(r, 400))
      const collapsedCount = document.querySelectorAll('.tree-row').length
      const bigA = [...document.querySelectorAll('.tree-row')].find(r => r.textContent?.trim() === 'BigA')
      bigA?.click()
      await new Promise(r => setTimeout(r, 400))
      const expandedDomCount = document.querySelectorAll('.tree-row').length
      return { collapsedCount, expandedDomCount }
    })()`)
    assert.ok(treeStats.collapsedCount < 20, `folders should default collapsed, got ${treeStats.collapsedCount} rows`)
    assert.ok(treeStats.expandedDomCount < 70, `FileTree should virtualize 500+ rows, got ${treeStats.expandedDomCount} DOM rows`)
    const mem = adb('shell', 'dumpsys', 'meminfo', 'app.bedrock')
    const pssLine = mem.split('\n').find((l) => /TOTAL PSS:/.test(l))?.trim() ?? ''
    console.log(`9. LARGE VAULT (1000+ notes): passed (collapsed=${treeStats.collapsedCount} rows, expanded DOM=${treeStats.expandedDomCount} rows, ${pssLine})`)
  }

  assert.deepEqual(cdp.errors, [], `WebView console errors: ${JSON.stringify(cdp.errors)}`)
  console.log('ALL ANDROID E2E SCENARIOS PASSED (0 console errors)')
} finally {
  ensureOnlineNet()
  try {
    adb('shell', 'settings', 'put', 'system', 'user_rotation', '0')
    adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1')
  } catch {}
  try { cdp?.ws.close() } catch {}
  desktop.stop()
  await stopServer(server)
}
