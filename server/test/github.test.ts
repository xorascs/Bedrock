// Stateless GitHub Worker proxy tests (0 Durable Object wakeups): allowlist/SSRF, ETag 304, file cap, batch items, PR/Issue writes & readOnly guard.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { githubTokenFor, handleGithub, isRepoAllowed, validateAdminGithub } from '../src/github.ts'

const writer = { name: 'Dev', readOnly: false }
const reader = { name: 'Viewer', readOnly: true }
const baseEnv = {
  GITHUB_TOKEN: 'ghp_secret_test',
  GITHUB_ALLOWED_REPOS: 'team/game, studio/*',
} as unknown as Env

test('githubTokenFor prefers per-vault token and isRepoAllowed fails closed when token is set', () => {
  const env = { GITHUB_TOKEN: 'global', GITHUB_MAIN: 'per-vault', GITHUB_ALLOWED_REPOS: 'team/game' } as unknown as Env
  assert.equal(githubTokenFor(env, 'main'), 'per-vault')
  assert.equal(githubTokenFor(env, 'other'), 'global')

  assert.equal(isRepoAllowed('team/game', baseEnv, true).ok, true)
  assert.equal(isRepoAllowed('studio/fps', baseEnv, true).ok, true)
  assert.equal(isRepoAllowed('evil/repo', baseEnv, true).ok, false)
  // Fail-closed: token present without GITHUB_ALLOWED_REPOS must reject
  assert.equal(isRepoAllowed('team/game', { GITHUB_TOKEN: 'tok' } as unknown as Env, true).ok, false)
  // Public repo without token and without allowlist is allowed
  assert.equal(isRepoAllowed('team/game', {} as unknown as Env, false).ok, true)
  assert.equal(isRepoAllowed('bad/repo/extra', baseEnv, true).ok, false)
})

test('GET /gh/tree filters Unity noise, forwards ETag, and returns 304 on If-None-Match', async () => {
  const seenHeaders: HeadersInit[] = []
  const seenUrls: string[] = []
  const fetcher: typeof fetch = async (input, init) => {
    seenUrls.push(String(input))
    seenHeaders.push(init?.headers ?? {})
    const inm = (init?.headers as Record<string, string>)?.['If-None-Match']
    if (inm === '"v1"') return new Response(null, { status: 304 })
    return Response.json(
      {
        sha: 'abc1234567890',
        truncated: false,
        tree: [
          { path: 'Assets/_Project/Van.cs', type: 'blob', sha: '111', size: 512 },
          { path: 'Assets/_Project/Van.cs.meta', type: 'blob', sha: '222', size: 80 },
          { path: 'Library/Cache/x', type: 'blob', sha: '333', size: 10 },
        ],
      },
      { headers: { ETag: '"v1"' } },
    )
  }

  // Production ignores GITHUB_API_BASE when DEV !== '1'
  const prodEnv = { ...baseEnv, GITHUB_API_BASE: 'http://127.0.0.1:9999' } as unknown as Env
  const res1 = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=team/game&branch=main'), prodEnv, 'main', 'tree', writer, fetcher)
  assert.equal(res1.status, 200)
  assert.equal(res1.headers.get('ETag'), '"v1"')
  assert.match(seenUrls[0], /^https:\/\/api\.github\.com\/repos\/team\/game\/git\/trees\/main\?recursive=1$/)
  assert.equal((seenHeaders[0] as Record<string, string>).Authorization, 'Bearer ghp_secret_test')
  const body = (await res1.json()) as { sha: string; entries: { path: string }[] }
  assert.equal(body.sha, 'abc1234567890')
  assert.deepEqual(
    body.entries.map((e) => e.path),
    ['Assets/_Project/Van.cs'],
  )

  const res304 = await handleGithub(
    new Request('https://srv/v/main/gh/tree?repo=team/game&branch=main', { headers: { 'If-None-Match': '"v1"' } }),
    prodEnv,
    'main',
    'tree',
    writer,
    fetcher,
  )
  assert.equal(res304.status, 304)

  // Forbidden repo -> 403 without calling fetcher
  const callsBefore = seenUrls.length
  const blocked = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=other/repo'), prodEnv, 'main', 'tree', writer, fetcher)
  assert.equal(blocked.status, 403)
  assert.equal(seenUrls.length, callsBefore)
})

test('GET /gh/file serves text & wav with nosniff, rejects traversal (400) and >5MB (413)', async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('Big.wav')) return new Response(new Uint8Array(10), { headers: { 'Content-Length': String(6 * 1024 * 1024) } })
    if (url.includes('Hit.wav')) return new Response(new Uint8Array([82, 73, 70, 70]))
    if (url.includes('Logo.png')) return new Response(new Uint8Array([137, 80, 78, 71]))
    if (url.includes('Icon.svg')) return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>')
    if (url.includes('Cover.jpg')) return new Response(new Uint8Array([255, 216, 255]))
    if (url.includes('Photo.jpeg')) return new Response(new Uint8Array([255, 216, 255]))
    if (url.includes('App.ico')) return new Response(new Uint8Array([0, 0, 1, 0]))
    return new Response('public class Van {}')
  }

  const cs = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Van.cs'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(cs.status, 200)
  assert.equal(cs.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(await cs.text(), 'public class Van {}')

  const wav = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Hit.wav'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(wav.status, 200)
  assert.equal(wav.headers.get('Content-Type'), 'audio/wav')
  assert.deepEqual(new Uint8Array(await wav.arrayBuffer()), new Uint8Array([82, 73, 70, 70]))

  const png = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Logo.png'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(png.status, 200)
  assert.equal(png.headers.get('Content-Type'), 'image/png')
  assert.deepEqual(new Uint8Array(await png.arrayBuffer()), new Uint8Array([137, 80, 78, 71]))

  const jpg = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Cover.jpg'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(jpg.headers.get('Content-Type'), 'image/jpeg')

  const jpeg = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Photo.jpeg'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(jpeg.headers.get('Content-Type'), 'image/jpeg')

  const ico = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/App.ico'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(ico.headers.get('Content-Type'), 'image/x-icon')

  const svg = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Icon.svg'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(svg.status, 200)
  assert.equal(svg.headers.get('Content-Type'), 'image/svg+xml')
  assert.equal(svg.headers.get('Content-Security-Policy'), "default-src 'none'; style-src 'unsafe-inline'")

  const big = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=Assets/Big.wav'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(big.status, 413)

  const badPath = await handleGithub(new Request('https://srv/v/main/gh/file?repo=team/game&branch=main&path=../etc/passwd'), baseEnv, 'main', 'file', writer, fetcher)
  assert.equal(badPath.status, 400)
})

test('GET /gh/commits and GET /gh/items return commit info and batch issue/PR/commit statuses', async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('/commits?')) {
      return Response.json([
        {
          sha: 'deadbeef1234567',
          html_url: 'https://github.com/team/game/commit/deadbeef1234567',
          commit: { message: 'Tune van speed\nDetails', author: { name: 'Alex', date: '2026-06-10T12:00:00Z' } },
        },
      ])
    }
    if (url.endsWith('/issues/42')) {
      return Response.json({ number: 42, state: 'open', title: 'Fix physics', html_url: 'https://github.com/team/game/issues/42', user: { login: 'dev1' } })
    }
    if (url.endsWith('/issues/15')) {
      return Response.json({
        number: 15,
        state: 'closed',
        title: 'Balance XP',
        html_url: 'https://github.com/team/game/pull/15',
        user: { login: 'gd' },
        pull_request: { merged_at: '2026-06-09T10:00:00Z' },
      })
    }
    if (url.endsWith('/commits/abcdef1')) {
      return Response.json({ sha: 'abcdef1999', html_url: 'https://github.com/team/game/commit/abcdef1999', commit: { message: 'Init', author: { name: 'Dev' } } })
    }
    return new Response('not found', { status: 404 })
  }

  const cRes = await handleGithub(
    new Request('https://srv/v/main/gh/commits?repo=team/game&branch=main&path=Assets/Van.cs'),
    baseEnv,
    'main',
    'commits',
    writer,
    fetcher,
  )
  assert.equal(cRes.status, 200)
  const cJson = (await cRes.json()) as { commit: { sha: string; message: string } }
  assert.equal(cJson.commit.sha, 'deadbeef1234567')
  assert.equal(cJson.commit.message, 'Tune van speed')

  const iRes = await handleGithub(
    new Request('https://srv/v/main/gh/items?repo=team/game&refs=issue:42,pr:15,commit:abcdef1'),
    baseEnv,
    'main',
    'items',
    writer,
    fetcher,
  )
  assert.equal(iRes.status, 200)
  const iJson = (await iRes.json()) as { items: Record<string, { state: string; kind: string }> }
  assert.equal(iJson.items['issue:42'].state, 'open')
  assert.equal(iJson.items['pr:15'].state, 'merged')
  assert.equal(iJson.items['commit:abcdef1'].state, 'commit')
})

test('POST /gh/pr & POST /gh/issue enforce readOnly (403), validate file extensions, retry branch 422, and pass existing sha', async () => {
  // readOnly blocked for both PR and Issue
  const roPr = await handleGithub(
    new Request('https://srv/v/main/gh/pr', { method: 'POST', body: JSON.stringify({ repo: 'team/game' }) }),
    baseEnv,
    'main',
    'pr',
    reader,
  )
  assert.equal(roPr.status, 403)
  const roIssue = await handleGithub(
    new Request('https://srv/v/main/gh/issue', { method: 'POST', body: JSON.stringify({ repo: 'team/game', title: 'Hi' }) }),
    baseEnv,
    'main',
    'issue',
    reader,
  )
  assert.equal(roIssue.status, 403)

  // Disallowed .cs extension on PR -> 400
  const badExt = await handleGithub(
    new Request('https://srv/v/main/gh/pr', {
      method: 'POST',
      body: JSON.stringify({ repo: 'team/game', baseBranch: 'main', branchName: 'bedrock/hack', path: 'Assets/Hack.cs', content: 'x', title: 'Hack' }),
    }),
    baseEnv,
    'main',
    'pr',
    writer,
  )
  assert.equal(badExt.status, 400)

  let refCreates = 0
  let putBody: Record<string, unknown> | null = null
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: 'base_sha_1' } })
    if (url.endsWith('/git/refs') && method === 'POST') {
      refCreates++
      if (refCreates === 1) return Response.json({ message: 'Reference already exists' }, { status: 422 })
      return Response.json({ ref: JSON.parse(String(init?.body)).ref }, { status: 201 })
    }
    if (url.includes('/contents/Assets/Data/xp.json') && method === 'GET') return Response.json({ sha: 'old_file_sha' })
    if (url.includes('/contents/Assets/Data/xp.json') && method === 'PUT') {
      putBody = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ commit: { sha: 'commit_sha_2' } }, { status: 200 })
    }
    if (url.endsWith('/pulls') && method === 'POST') {
      const b = JSON.parse(String(init?.body)) as { head: string; base: string; title: string }
      return Response.json({ number: 77, html_url: 'https://github.com/team/game/pull/77', head: b.head }, { status: 201 })
    }
    if (url.endsWith('/issues') && method === 'POST') {
      return Response.json({ number: 88, html_url: 'https://github.com/team/game/issues/88', title: 'Bug', state: 'open' }, { status: 201 })
    }
    return new Response('unexpected: ' + method + ' ' + url, { status: 500 })
  }

  const prRes = await handleGithub(
    new Request('https://srv/v/main/gh/pr', {
      method: 'POST',
      body: JSON.stringify({
        repo: 'team/game',
        baseBranch: 'main',
        branchName: 'bedrock/balance-xp',
        path: 'Assets/Data/xp.json',
        content: '{"rows":[]}',
        title: 'Update XP',
      }),
    }),
    baseEnv,
    'main',
    'pr',
    writer,
    fetcher,
  )
  assert.equal(prRes.status, 201)
  assert.equal(refCreates, 2) // retried with suffix on 422 collision
  assert.equal(putBody!.sha, 'old_file_sha')
  const prJson = (await prRes.json()) as { number: number; branch: string; url: string }
  assert.equal(prJson.number, 77)
  assert.match(prJson.branch, /^bedrock\/balance-xp-[a-z0-9]+$/)

  const issueRes = await handleGithub(
    new Request('https://srv/v/main/gh/issue', {
      method: 'POST',
      body: JSON.stringify({ repo: 'team/game', title: 'Fix van', body: 'Details', labels: ['bug'] }),
    }),
    baseEnv,
    'main',
    'issue',
    writer,
    fetcher,
  )
  assert.equal(issueRes.status, 201)
  const issueJson = (await issueRes.json()) as { number: number; url: string }
  assert.equal(issueJson.number, 88)
})

test('validateAdminGithub & handleGithub fallback: panel token used only without Worker secret, still enforces allowlist', async () => {
  assert.equal(validateAdminGithub({ token: '', allowedRepos: 'team/game' }, false).ok, false)
  assert.equal(validateAdminGithub({ token: 'bad token with space', allowedRepos: 'team/game' }, false).ok, false)
  assert.equal(validateAdminGithub({ token: 'github_pat_1234567890', allowedRepos: '' }, false).ok, false)
  assert.equal(validateAdminGithub({ token: 'github_pat_1234567890', allowedRepos: 'evil..repo/x' }, false).ok, false)
  const validNew = validateAdminGithub({ token: 'github_pat_1234567890', allowedRepos: 'team/game, studio/*' }, false)
  assert.deepEqual(validNew, { ok: true, token: 'github_pat_1234567890', allowedRepos: 'team/game, studio/*' })
  // Leaving token blank when one already exists keeps it and updates allowlist only
  const keepToken = validateAdminGithub({ token: '', allowedRepos: 'studio/*' }, true)
  assert.deepEqual(keepToken, { ok: true, allowedRepos: 'studio/*' })

  const seenAuth: string[] = []
  let adminLookups = 0
  const adminReader = async () => {
    adminLookups++
    return { token: 'github_pat_panel_only', allowedRepos: 'team/game' }
  }
  const fetcher: typeof fetch = async (_input, init) => {
    seenAuth.push(String((init?.headers as Record<string, string>)?.Authorization ?? ''))
    return Response.json({ sha: 'tree_sha', tree: [{ path: 'Assets/A.cs', type: 'blob', sha: '1', size: 10 }] })
  }

  // Without Worker secret: reads :admin panel config and applies token + allowlist
  const okRes = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=team/game&branch=main'), {} as unknown as Env, 'main', 'tree', writer, fetcher, adminReader)
  assert.equal(okRes.status, 200)
  assert.equal(adminLookups, 1)
  assert.equal(seenAuth[0], 'Bearer github_pat_panel_only')

  const deniedRes = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=other/repo&branch=main'), {} as unknown as Env, 'main', 'tree', writer, fetcher, adminReader)
  assert.equal(deniedRes.status, 403)

  // Token removed (no secret, empty panel record): GitHub is off, nothing is fetched anonymously
  const calls = seenAuth.length
  const offRes = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=team/game&branch=main'), {} as unknown as Env, 'main', 'tree', writer, fetcher, async () => ({ token: '', allowedRepos: 'team/game' }))
  assert.equal(offRes.status, 501)
  assert.equal(seenAuth.length, calls)

  // With Worker secret: adminReader is NEVER called (0 DO lookups), Worker secret wins
  const secretRes = await handleGithub(new Request('https://srv/v/main/gh/tree?repo=team/game&branch=main'), baseEnv, 'main', 'tree', writer, fetcher, adminReader)
  assert.equal(secretRes.status, 200)
  assert.equal(adminLookups, 2) // unchanged from before
  assert.equal(seenAuth[1], 'Bearer ghp_secret_test')
})
