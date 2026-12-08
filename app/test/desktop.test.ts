import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanPrefs, DEFAULT_PREFS, DEFAULT_UPDATE_REPO, migrate, newVaultId, resolveUpdateFeed } from '../src/main/config.ts'
import { absolutizeCss } from '../src/renderer/src/pdfOptions.ts'
import { conflicts, findCommand, hotkeyFromEvent, hotkeysOf, normalizeHotkey } from '../src/renderer/src/hotkeys.ts'
import { accentVars, THEMES, themeCss, themePreview, titleBarColours } from '../src/renderer/src/theme.ts'
import { parseUri, windowMode } from '../src/renderer/src/uri.ts'
import { createConfirmQueue } from '../src/renderer/src/confirmQueue.ts'
import { createNoticeStore } from '../src/renderer/src/notice.ts'

test('old single-vault config becomes a list with one active vault', () => {
  const s = migrate({ vaultPath: 'D:/Notes', serverUrl: 'https://s', vaultId: 'main', userName: 'ann', accessKey: 'enc:xyz' })
  assert.deepEqual(s.vaults, [{ id: 'v1', label: 'main', vaultPath: 'D:/Notes', serverUrl: 'https://s', vaultId: 'main', userName: 'ann', accessKey: 'enc:xyz' }])
  assert.equal(s.active, 'v1')
  assert.deepEqual(s.prefs, DEFAULT_PREFS)
})

test('new config: bad entries dropped, missing active falls back to the first', () => {
  const v = { vaultPath: 'D:/A', serverUrl: 'x', vaultId: 'a', userName: 'u' }
  const s = migrate({ vaults: [{ ...v, id: 'v1', label: 'A' }, { ...v, id: 'v1' }, { id: '../x', ...v }, { id: 'v3' }, { ...v, id: 'v2' }], active: 'gone' })
  assert.deepEqual(s.vaults.map((x) => x.id), ['v1', 'v2'])
  assert.equal(s.vaults[1].label, 'a')
  assert.equal(s.active, 'v1')
  assert.equal(migrate(null).active, null)
  assert.equal(newVaultId(s.vaults), 'v3')
})

test('prefs: only valid values are kept', () => {
  const p = cleanPrefs({ autoUpdate: 'no', spellcheck: ['ru', 'xx', 'ru', 5], zoom: 99, linksInViewer: 'yes' }, DEFAULT_PREFS, ['ru', 'en-US'])
  assert.equal(p.autoUpdate, true)
  assert.deepEqual(p.spellcheck, ['ru'])
  assert.equal(p.zoom, 5)
  assert.equal(p.linksInViewer, false)
  assert.equal(cleanPrefs({ autoUpdate: false }, DEFAULT_PREFS).autoUpdate, false)
})

test('auto-update feed: fixed GitHub Releases feed, toggleable off, legacy config preserved', () => {
  assert.deepEqual(resolveUpdateFeed(DEFAULT_PREFS), { provider: 'github', ...DEFAULT_UPDATE_REPO })
  assert.equal(resolveUpdateFeed({ autoUpdate: false }), null)
  // Legacy config.json with old updateUrl upgrades to fixed GitHub auto-updates while preserving per-user server & key
  const legacy = migrate({
    vaults: [{ id: 'v1', label: 'Team', vaultPath: 'D:/Notes', serverUrl: 'https://custom.example', vaultId: 'team', userName: 'ann', accessKey: 'enc:secret' }],
    active: 'v1',
    prefs: { updateUrl: 'https://old.mirror/', spellcheck: ['ru'], linksInViewer: false, zoom: 0, lang: 'ru', idleDays: 14 },
  })
  assert.equal(legacy.prefs.autoUpdate, true)
  assert.equal('updateUrl' in legacy.prefs, false)
  assert.equal(legacy.vaults[0].serverUrl, 'https://custom.example')
  assert.equal(legacy.vaults[0].accessKey, 'enc:secret')
})

test('hotkeys normalise to one spelling', () => {
  assert.equal(normalizeHotkey('ctrl+shift+k'), 'Mod+Shift+K')
  assert.equal(normalizeHotkey('Shift+Cmd+K'), 'Mod+Shift+K')
  assert.equal(normalizeHotkey('Alt+D'), 'Alt+D')
  assert.equal(normalizeHotkey('f2'), 'F2')
  assert.equal(normalizeHotkey('Ctrl++'), 'Mod+=')
  assert.equal(normalizeHotkey('Ctrl+Shift'), null)
  assert.equal(normalizeHotkey('Ctrl+A+B'), null)
})

const ev = (code: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}, target?: unknown) => ({
  code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods, target,
})

test('key presses match by physical key, whatever the layout', () => {
  assert.equal(hotkeyFromEvent(ev('KeyK', { ctrlKey: true, shiftKey: true })), 'Mod+Shift+K')
  assert.equal(hotkeyFromEvent(ev('Digit1', { metaKey: true })), 'Mod+1')
  assert.equal(hotkeyFromEvent(ev('Equal', { ctrlKey: true })), 'Mod+=')
  assert.equal(hotkeyFromEvent(ev('F2')), 'F2')
  assert.equal(hotkeyFromEvent(ev('ShiftLeft', { shiftKey: true })), null)
})

test('overrides, several hotkeys, conflicts and matching', () => {
  const commands = [
    { id: 'new', hotkey: 'Ctrl+N' },
    { id: 'graph', hotkey: 'Ctrl+G' },
    { id: 'plain', hotkey: 'K' },
  ]
  const overrides = { graph: ['Mod+G', 'Mod+Shift+G'], new: [] as string[] }
  assert.deepEqual(hotkeysOf(commands[0], overrides), [])
  assert.deepEqual(hotkeysOf(commands[1], overrides), ['Mod+G', 'Mod+Shift+G'])
  assert.equal(findCommand(ev('KeyG', { ctrlKey: true, shiftKey: true }), commands, overrides)?.id, 'graph')
  assert.equal(findCommand(ev('KeyN', { ctrlKey: true }), commands, overrides), undefined)
  assert.equal(findCommand(ev('KeyK'), commands, {})?.id, 'plain')
  assert.equal(findCommand(ev('KeyK', {}, { tagName: 'INPUT' }), commands, {}), undefined) // typing, not a hotkey
  assert.deepEqual([...conflicts(commands, { plain: ['Mod+G'] })], [['Mod+G', ['graph', 'plain']]])
})

test('accent colour per mode', () => {
  const light = accentVars('#0d7480', false)!
  const dark = accentVars('#0d7480', true)!
  assert.equal(light.accent, '#0d7480')
  assert.equal(light['accent-ink'], '#ffffff')
  assert.match(dark.accent, /^#[0-9a-f]{6}$/)
  assert.notEqual(dark.accent, '#0d7480') // lightened for dark backgrounds
  assert.equal(dark['accent-ink'], '#10181c')
  assert.equal(accentVars('#ffd400', false)!['accent-ink'], '#10181c') // yellow: dark text on it
  assert.equal(accentVars('red', false), null)
})

test('theme CSS merges the preset and the accent', () => {
  assert.equal(themeCss('', ''), '')
  const css = themeCss('forest', '#4a5bd4')
  assert.match(css, /:root\[data-theme='light'\] \{[^}]*--bg: #f6f8f4;[^}]*--accent: #4a5bd4;/)
  assert.match(css, /:root\[data-theme='dark'\] \{[^}]*--bg: #141a14;/)
  assert.ok(!themeCss('forest', '').includes('#4a5bd4'))
  assert.deepEqual(titleBarColours('forest', true), { color: '#19211a', symbolColor: '#9fad9b' })
  assert.equal(titleBarColours('', true), undefined)
})

test('bedrock:// links', () => {
  assert.deepEqual(parseUri('bedrock://open?vault=main&file=Folder%2FNote&x-success=foo'), { action: 'open', vault: 'main', file: 'Folder/Note', xSuccess: 'foo' })
  assert.deepEqual(parseUri('bedrock://open/?file=Note%23Part'), { action: 'open', vault: undefined, file: 'Note', heading: 'Part' })
  assert.deepEqual(parseUri('bedrock://open?file=Note&heading=Intro'), { action: 'open', vault: undefined, file: 'Note', heading: 'Intro' })
  assert.deepEqual(parseUri('bedrock://new?name=Idea&content=Hello%20world&folder=Inbox'), { action: 'new', vault: undefined, name: 'Idea', content: 'Hello world', folder: 'Inbox' })
  assert.deepEqual(parseUri('bedrock://daily?vault=team'), { action: 'daily', vault: 'team' })
  assert.deepEqual(parseUri('bedrock://unique'), { action: 'unique', vault: undefined })
  assert.deepEqual(parseUri('bedrock://search?query=tag%3Aidea'), { action: 'search', vault: undefined, query: 'tag:idea' })
  assert.equal(parseUri('bedrock://open'), null)
  assert.equal(parseUri('bedrock://format-disk'), null)
  assert.equal(parseUri('https://open?file=x'), null)
})

test('window mode from the URL hash', () => {
  assert.deepEqual(windowMode(''), { kind: 'main' })
  assert.deepEqual(windowMode(`#popout=${encodeURIComponent(JSON.stringify({ kind: 'note', id: 'a+b' }))}`), { kind: 'popout', view: { kind: 'note', id: 'a+b' } })
  assert.deepEqual(windowMode(`#file=${encodeURIComponent('C:\\Notes\\a b.md')}`), { kind: 'file', path: 'C:\\Notes\\a b.md' })
  assert.deepEqual(windowMode('#popout=%7Bbad'), { kind: 'main' })
})

test('CSS urls become absolute for the print page', () => {
  const css = `@font-face { src: url("./onest.woff2") } a { background: url(img/x.png) } b { background: url(data:image/png;base64,AA) } c { background: url('https://x/y.png') }`
  const out = absolutizeCss(css, 'file:///C:/app/renderer/assets/index.css')
  assert.match(out, /url\("file:\/\/\/C:\/app\/renderer\/assets\/onest\.woff2"\)/)
  assert.match(out, /url\(file:\/\/\/C:\/app\/renderer\/assets\/img\/x\.png\)/)
  assert.match(out, /url\(data:image\/png;base64,AA\)/)
  assert.match(out, /url\('https:\/\/x\/y\.png'\)/)
})

test('Google account: kept only with an email and a sealed refresh token; idle sign-out after idleDays', async () => {
  const a = { email: 'ann@gmail.com', name: 'Ann', picture: 'https://lh3.googleusercontent.com/a/photo', refresh: 'enc:xyz', lastActive: 5 }
  assert.deepEqual(migrate({ vaults: [], account: a }).account, a)
  assert.equal(migrate({ vaults: [], account: { ...a, picture: 'javascript:alert(1)' } }).account?.picture, undefined)
  assert.equal(migrate({ vaults: [], account: { email: 'ann@gmail.com' } }).account, null)
  assert.equal(migrate(null).account, null)
  assert.equal(cleanPrefs({ idleDays: 7 }, DEFAULT_PREFS).idleDays, 7)
  assert.equal(cleanPrefs({ idleDays: 3 }, DEFAULT_PREFS).idleDays, DEFAULT_PREFS.idleDays) // only offered values
  const { idleExpired, profileOf } = await import('../src/main/google.ts')
  const day = 86_400_000
  assert.equal(idleExpired(0, 8 * day, 7), true)
  assert.equal(idleExpired(0, 6 * day, 7), false)
  assert.equal(idleExpired(0, 999 * day, 0), false) // 0: never
  const jwt = ['x', Buffer.from(JSON.stringify({ email: 'bob@x.org', picture: 'https://lh3.googleusercontent.com/bob', exp: 100 })).toString('base64url'), 'sig'].join('.')
  assert.deepEqual(profileOf(jwt), { email: 'bob@x.org', name: 'bob', picture: 'https://lh3.googleusercontent.com/bob', exp: 100_000 })
})

test('Google OAuth callback page: renders Frost-and-slate success/error UI and escapes untrusted input', async () => {
  const { authCallbackPage } = await import('../src/main/google.ts')

  const okHtml = authCallbackPage({
    ok: true,
    theme: 'dark',
    profile: { name: 'Алиса <script>alert(1)</script>', email: 'alice"x@example.com' },
  })
  assert.match(okHtml, /data-theme="dark"/)
  assert.match(okHtml, /data-motion/)
  assert.match(okHtml, /class="stage is-ok" data-enter/)
  assert.match(okHtml, /m-enter/)
  assert.match(okHtml, /--m-ease-enter: cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
  assert.match(okHtml, /data-enter-step/)
  assert.match(okHtml, /Вход выполнен/)
  assert.match(okHtml, /Сессия активна/)
  assert.match(okHtml, /#0d7480/)
  assert.match(okHtml, /#4cc2cd/)
  assert.match(okHtml, /prefers-reduced-motion/)
  assert.match(okHtml, /Алиса &lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(okHtml, /alice&quot;x@example\.com/)
  assert.doesNotMatch(okHtml, /<script>alert\(1\)<\/script>/)

  const okNoProfile = authCallbackPage({ ok: true })
  assert.match(okNoProfile, /lang="ru" data-theme="auto"/)
  assert.doesNotMatch(okNoProfile, /class="account-card"/)

  const errEn = authCallbackPage({ ok: false, lang: 'en', theme: 'light', error: 'access_denied' })
  assert.match(errEn, /lang="en" data-theme="light"/)
  assert.match(errEn, /class="stage is-err" data-enter/)
  assert.match(errEn, /Sign-in was not completed/)
  assert.match(errEn, /Access was denied/)

  const errXss = authCallbackPage({ ok: false, error: '<img onerror=1>' })
  assert.match(errXss, /&lt;img onerror=1&gt;/)
  assert.doesNotMatch(errXss, /<img onerror=1>/)
})

test('every colour scheme is complete and readable in both modes', () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
  const keys = ['bg', 'bg-side', 'bg-soft', 'surface', 'text', 'muted', 'faint', 'border', 'border-strong', 'code-bg', 'accent', 'accent-soft', 'accent-text']
  for (const t of THEMES.slice(1)) {
    for (const mode of ['light', 'dark'] as const) {
      const v = t[mode]
      assert.deepEqual(Object.keys(v).sort(), [...keys].sort(), `${t.id} ${mode}`)
      assert.ok(ratio(v.text, v.bg) >= 7, `${t.id} ${mode}: text`)
      assert.ok(ratio(v.muted, v.surface) >= 4.5, `${t.id} ${mode}: muted`)
      assert.ok(ratio(v['accent-text'], v.bg) >= 4.5, `${t.id} ${mode}: accent text`)
      if (mode === 'light') assert.ok(ratio('#ffffff', v.accent) >= 4.5, `${t.id}: white on the accent button`)
    }
  }
  assert.equal(themePreview('', true).bg, '#131d22')
  assert.equal(themePreview('ocean', false, '#c2410c').accent, accentVars('#c2410c', false)!.accent)
})

test('confirm dialog queue shows one prompt at a time and resolves in order', async () => {
  const seen: (string | null)[] = []
  const q = createConfirmQueue((req) => seen.push(req?.title ?? null))
  q.answer(true) // no-op when idle
  const first = q.ask({ title: 'Delete A?', message: 'A', danger: true })
  const second = q.ask({ title: 'Delete B?', message: 'B', danger: true })
  assert.equal(q.current()?.title, 'Delete A?')
  q.answer(false)
  assert.equal(await first, false)
  assert.equal(q.current()?.title, 'Delete B?')
  q.answer(true)
  assert.equal(await second, true)
  assert.equal(q.current(), null)
  assert.deepEqual(seen, ['Delete A?', 'Delete B?', null])
})

test('notice store queues toasts, dismisses manually and expires automatically', async () => {
  const s = createNoticeStore(25, 25)
  let changes = 0
  const unsub = s.subscribe(() => changes++)
  const a = s.show('Bad name')
  const b = s.show('Done', 'info', 40)
  assert.deepEqual(s.list().map((n) => [n.text, n.tone]), [['Bad name', 'error'], ['Done', 'info']])
  s.dismiss(a)
  assert.deepEqual(s.list().map((n) => n.id), [b])
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(s.list(), [])
  assert.equal(changes, 4)
  unsub()
})

test('bedrock:// links: panes, silent / append / overwrite, choose-vault, callbacks', async () => {
  const { callbackUrl, writesVault } = await import('../src/renderer/src/uri.ts')
  assert.deepEqual(parseUri('bedrock://open?file=Note&paneType=split'), { action: 'open', vault: undefined, file: 'Note', paneType: 'split' })
  assert.deepEqual(parseUri('bedrock://open?file=Note&paneType=evil'), { action: 'open', vault: undefined, file: 'Note' })
  const add = parseUri('bedrock://new?name=Log&content=line&append&silent=true&x-error=app%3A%2F%2Ffail')!
  assert.deepEqual(add, { action: 'new', vault: undefined, name: 'Log', content: 'line', folder: undefined, silent: true, append: true, xError: 'app://fail' })
  assert.equal(writesVault(add), true)
  assert.equal(writesVault(parseUri('bedrock://new?name=Empty')!), false)
  assert.deepEqual(parseUri('bedrock://choose-vault'), { action: 'choose-vault' })
  assert.equal(callbackUrl('shortcuts://done?x=1', { name: 'A B' }), 'shortcuts://done?x=1&name=A+B')
  assert.equal(callbackUrl('javascript:alert(1)', {}), null)
  assert.equal(callbackUrl('', {}), null)
})

test('renderer CSP allows local bedrock-file: fetches and Wasm, but forbids unsafe-eval', async () => {
  const { readFileSync } = await import('node:fs')
  const html = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8')
  assert.match(html, /connect-src[^;"]*bedrock-file:/)
  assert.match(html, /img-src[^;"]*blob:/)
  assert.match(html, /script-src[^;"]*'wasm-unsafe-eval'/)
  assert.doesNotMatch(html, /'unsafe-eval'/)
})
