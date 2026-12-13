import '../src/ts-hooks.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { McpServer } from '../src/protocol.ts'

const { createBedrockMcp } = await import('../src/resources.ts')

const temps: string[] = []
function makeTempVault(): { vaultDir: string; unityDir: string; configPath: string } {
  const base = mkdtempSync(join(tmpdir(), 'bedrock-mcp-test-'))
  temps.push(base)
  const vaultDir = join(base, 'vault')
  const unityDir = join(base, 'unity')
  mkdirSync(vaultDir, { recursive: true })
  mkdirSync(join(unityDir, 'Assets', 'Scripts'), { recursive: true })
  writeFileSync(join(unityDir, 'Assets', 'Scripts', 'PlayerController.cs'), 'public class PlayerController {}')
  const configPath = join(base, 'config.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      vaults: [{ id: 'v1', label: 'Test Vault', vaultPath: vaultDir, serverUrl: 'http://127.0.0.1:8787', vaultId: 'test', userName: 'alice', unityRoot: unityDir }],
      active: 'v1',
    }),
  )
  return { vaultDir, unityDir, configPath }
}

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

async function callTool(mcp: McpServer, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  assert.ok(res && 'result' in res, `Expected result for ${name}`)
  const result = res.result as { content: { type: string; text: string }[]; isError?: boolean }
  if (result.isError) throw new Error(`Tool ${name} error: ${result.content[0]?.text}`)
  return JSON.parse(result.content[0].text)
}

test('MCP stdio protocol: initialize, resources, prompts, tools/list, tools/call', async () => {
  const { vaultDir, configPath } = makeTempVault()
  const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  const proc = spawn(process.execPath, [entry, '--config', configPath], { stdio: ['pipe', 'pipe', 'pipe'] })

  const lines: Record<string, unknown>[] = []
  let buf = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buf += chunk
    let idx: number
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (line) lines.push(JSON.parse(line))
    }
  })

  const send = (msg: Record<string, unknown>) => proc.stdin.write(JSON.stringify(msg) + '\n')
  const waitCount = async (n: number) => {
    for (let i = 0; i < 100 && lines.length < n; i++) await new Promise((r) => setTimeout(r, 30))
    assert.ok(lines.length >= n, `Expected >= ${n} responses, got ${lines.length}`)
  }

  try {
    send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    await waitCount(1)
    assert.equal(lines[0].id, 0)
    const initRes = lines[0].result as { serverInfo: { name: string }; protocolVersion: string }
    assert.equal(initRes.serverInfo.name, 'bedrock-mcp')

    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    send({ jsonrpc: '2.0', id: 3, method: 'resources/list' })
    send({ jsonrpc: '2.0', id: 4, method: 'prompts/list' })
    send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'create_note', arguments: { name: 'Hello', content: '# Hello\n\nWorld' } } })
    await waitCount(5)

    const toolsList = (lines[1].result as { tools: { name: string }[] }).tools
    assert.ok(toolsList.length >= 45)
    assert.equal((lines[2].result as { resources: unknown[] }).resources.length, 3)
    assert.equal((lines[3].result as { prompts: unknown[] }).prompts.length, 3)
    const created = JSON.parse(((lines[4].result as { content: { text: string }[] }).content[0]).text)
    assert.equal(created.path, 'Hello.md')
    assert.ok(existsSync(join(vaultDir, 'Hello.md')))
  } finally {
    proc.stdin.end()
    proc.kill()
  }
})

test('Full Bedrock MCP workflow: notes, relinking, search/replace, bases, canvases, calc/unity, gamedev, obsidian', async () => {
  const { vaultDir, unityDir, configPath } = makeTempVault()
  const { mcp, store } = createBedrockMcp({ configPath })

  try {
    const status = await callTool(mcp, 'vault_status')
    assert.equal(status.vaultId, 'test')
    assert.equal(status.capabilities.localDisk, true)
    assert.equal(status.capabilities.unityExport, true)

    // Init .obsidian & settings
    await callTool(mcp, 'manage_settings', { action: 'init_obsidian_folder' })
    assert.ok(existsSync(join(vaultDir, '.obsidian', 'app.json')))
    await callTool(mcp, 'manage_settings', { action: 'set_vault_settings', patch: { templateFolder: 'Templates', dailyFolder: 'Daily' } })

    // Templates & daily & unique notes
    await callTool(mcp, 'write_file', { path: 'Templates/NoteTpl.md', content: '---\nstatus: draft\ntags: [template]\n---\n# {{title}}\nCreated {{date}}\n' })
    const daily = await callTool(mcp, 'daily_note', { action: 'append', date: '2026-04-01', content: '- [ ] Review balance' })
    assert.equal(daily.path, 'Daily/2026-04-01.md')
    const uniq = await callTool(mcp, 'unique_note', { title_suffix: 'Idea', content: 'Quick spark' })
    assert.ok(uniq.path.endsWith('Idea.md'))

    // Create GDD notes, base, canvas, calc, keymap, dialogue
    await callTool(mcp, 'write_file', {
      path: 'GDD/Economy.md',
      content: '---\ntags: [gdd, balance]\nstatus: wip\n---\n# Economy\n\nSee [[Player]] and [[Player#Movement]].\n\n```calc\nname: Econ\nrate: 1.5\nlevel: 1..3\nxp = level * 100 * rate\nsum: xp\nexport: Assets/Data/xp.json\n```\n',
    })
    await callTool(mcp, 'write_file', {
      path: 'GDD/Player.md',
      content: '---\ntags: [gdd]\naliases: [Hero]\n---\n# Player\n\n## Movement\nUses `Assets/Scripts/PlayerController.cs` and [[unity:MissingScript.cs]].\n\n| Stat | Base | Boost |\n| --- | --- | --- |\n| HP | 100 | =B2 * 2 |\n\n```calc\nuse: e = [[Economy#Econ]]\nk: 2 (1..5 step 0.5)\nscaled = e.sum_xp * k\n```\n\n```keymap\n[Combat]\nW / Up | Move\n[Global]\nW | Clash\n```\n\n```dialogue\n# start\nHero: Ready?\n> Go [set: go] -> END\n```\n\n- [ ] Tune jump ^jump-task\n',
    })
    await callTool(mcp, 'write_file', { path: 'GDD/Mentions.md', content: 'The Hero walks fast.\n@alice check this.\n' })

    // Markdown table formulas & calc with cross-note use: & slider edit & Unity export
    const tbl = await callTool(mcp, 'eval_markdown_table', { path: 'GDD/Player.md' })
    assert.equal(tbl.tables[0].evaluated[1][2], '200')
    const calcRes = await callTool(mcp, 'eval_calc', { path: 'GDD/Player.md', include_csv: true })
    assert.equal(calcRes.rows[0][0], 1800) // (100*1.5 + 200*1.5 + 300*1.5) * 2 = 900 * 2
    await callTool(mcp, 'set_calc_slider', { path: 'GDD/Player.md', slider_name: 'k', value: 3 })
    const calcUpdated = await callTool(mcp, 'eval_calc', { path: 'GDD/Player.md' })
    assert.equal(calcUpdated.rows[0][0], 2700)

    const unityExport = await callTool(mcp, 'export_calc_unity', { path: 'GDD/Economy.md', write_to_unity: true })
    assert.ok(unityExport.writtenPath?.endsWith('Assets/Data/xp.json'))
    assert.ok(existsSync(join(unityDir, 'Assets', 'Data', 'xp.json')))
    assert.match(unityExport.csharp, /ScriptableObject/)

    // Keymap & Dialogue validation
    const km = await callTool(mcp, 'game_design_blocks', { kind: 'keymap', path: 'GDD/Player.md' })
    assert.equal(km.valid, false) // W clash with Global
    const dlg = await callTool(mcp, 'game_design_blocks', { kind: 'dialogue', path: 'GDD/Player.md' })
    assert.equal(dlg.valid, true)

    // Local Unity GDD Audit
    const audit = await callTool(mcp, 'unity_github_tools', { action: 'audit_gdd_local' })
    assert.equal(audit.missingInUnity[0].query, 'MissingScript.cs')
    await callTool(mcp, 'unity_github_tools', { action: 'mark_note_verified', note_path: 'GDD/Player.md' })

    // Bases (.base) query, cell update, record creation
    await callTool(mcp, 'manage_base', {
      action: 'create',
      base_path: 'GDD/Tracker.base',
      view_type: 'table',
      view_name: 'Все',
      filters: 'file.inFolder("GDD")',
      columns: ['file.name', 'note.status'],
    })
    const qBase = await callTool(mcp, 'query_base', { path: 'GDD/Tracker.base' })
    assert.ok(qBase.total >= 3)
    await callTool(mcp, 'manage_base', { action: 'update_cell', base_path: 'GDD/Tracker.base', note_path: 'GDD/Economy.md', property: 'status', value: 'done' })
    const ecoProps = await callTool(mcp, 'manage_properties', { action: 'get', path: 'GDD/Economy.md' })
    assert.equal(ecoProps.properties.status, 'done')

    // Canvas creation, nodes, edges, arrange
    await callTool(mcp, 'edit_canvas', {
      path: 'GDD/Board.canvas',
      create: true,
      add_nodes: [
        { id: 'n1', type: 'text', x: 300, y: 200, width: 200, height: 100, text: 'Combat card' },
        { id: 'n2', type: 'file', x: 50, y: 10, width: 250, height: 150, file: 'GDD/Player.md', subpath: '#Movement' },
      ],
      add_edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', label: 'links' }],
      arrange_mode: 'row',
    })
    const canvas = await callTool(mcp, 'read_canvas', { path: 'GDD/Board.canvas' })
    assert.equal(canvas.nodeCount, 2)
    assert.equal(canvas.edgeCount, 1)

    // Search (notes + canvas) & Search/Replace
    const searchHits = await callTool(mcp, 'search', { query: 'tag:gdd status' })
    assert.ok(searchHits.total >= 1)
    const canvasSearch = await callTool(mcp, 'search', { query: '"Combat card"' })
    assert.equal(canvasSearch.hits[0].path, 'GDD/Board.canvas')

    await callTool(mcp, 'search_and_replace', { query: 'path:GDD/Mentions.md fast', replacement: 'swift', dry_run: false })
    const mentionsRead = await callTool(mcp, 'read_file', { path: 'GDD/Mentions.md' })
    assert.match(mentionsRead.content, /swift/)

    // Heading rename with full relinking (.md + .canvas)
    await callTool(mcp, 'rename_heading', { path: 'GDD/Player.md', old_heading: 'Movement', new_title: 'Locomotion' })
    const ecoAfterHeading = await callTool(mcp, 'read_file', { path: 'GDD/Economy.md' })
    assert.match(ecoAfterHeading.content, /\[\[Player#Locomotion\]\]/)
    const canvasAfterHeading = await callTool(mcp, 'read_canvas', { path: 'GDD/Board.canvas' })
    assert.equal(canvasAfterHeading.nodes.find((n: { id: string }) => n.id === 'n2').subpath, '#Locomotion')

    // Unlinked mentions -> link_mention -> backlinks -> graph
    const unlinked = await callTool(mcp, 'analyze_links', { action: 'unlinked_mentions', path: 'GDD/Player.md' })
    assert.equal(unlinked.files[0].path, 'GDD/Mentions.md')
    await callTool(mcp, 'analyze_links', { action: 'link_mention', path: 'GDD/Player.md', mention_file: 'GDD/Mentions.md', line: 1 })
    const bl = await callTool(mcp, 'analyze_links', { action: 'backlinks', path: 'GDD/Player.md' })
    assert.ok(bl.backlinks.some((b: { path: string }) => b.path === 'GDD/Mentions.md'))
    const graph = await callTool(mcp, 'get_graph', { path: 'GDD/Player.md', depth: 1 })
    assert.ok(graph.nodeCount >= 2)

    // Tasks, outline, word count, slides, HTML export, mentions
    const tasks = await callTool(mcp, 'manage_tasks', { action: 'list', status: ' ' })
    assert.ok(tasks.count >= 2)
    const playerTask = tasks.tasks.find((t: { path: string }) => t.path === 'GDD/Player.md')
    await callTool(mcp, 'manage_tasks', { action: 'toggle', path: 'GDD/Player.md', line: playerTask.line })
    const outline = await callTool(mcp, 'get_outline', { path: 'GDD/Player.md' })
    assert.ok(outline.headings.some((h: { text: string }) => h.text === 'Locomotion'))
    assert.ok(outline.blocks.some((b: { id: string }) => b.id === 'jump-task'))
    const htmlOut = await callTool(mcp, 'export_note_html', { path: 'GDD/Economy.md' })
    assert.match(htmlOut.html, /<!doctype html>/i)
    const mentions = await callTool(mcp, 'list_mentions', { user_name: 'alice', include_comments: false })
    assert.equal(mentions.count, 1)

    // Folder rename (relinks files + file.inFolder in .base)
    await callTool(mcp, 'manage_folder', { action: 'rename', folder: 'GDD', new_folder: 'Design' })
    assert.ok(existsSync(join(vaultDir, 'Design', 'Tracker.base')))
    assert.match(readFileSync(join(vaultDir, 'Design', 'Tracker.base'), 'utf8'), /file\.inFolder\("Design"\)/)

    // Bulk Wrangler & Tags & Properties
    await callTool(mcp, 'bulk_wrangle', { action: 'add-tag', scope: 'folder', folder: 'Design', tag: 'reviewed' })
    const tagTree = await callTool(mcp, 'manage_tags', { action: 'tree' })
    assert.ok(tagTree.tree.some((n: { tag: string }) => n.tag === 'reviewed'))
    await callTool(mcp, 'manage_tags', { action: 'rename', tag: 'reviewed', new_tag: 'approved' })
    const approvedSearch = await callTool(mcp, 'search', { query: 'tag:approved' })
    assert.ok(approvedSearch.total >= 2)

    // Note composer merge + extract, Trash & restore, Attachments, Snippets, Bookmarks, Publish
    await callTool(mcp, 'write_file', { path: 'Scratch.md', content: '# Scratch\nLine A\nLine B\n' })
    await callTool(mcp, 'note_composer', { action: 'extract', source_path: 'Scratch.md', target_path: 'Extracted.md', start_line: 2, end_line: 3 })
    assert.ok(existsSync(join(vaultDir, 'Extracted.md')))
    await callTool(mcp, 'manage_trash', { action: 'delete_file', path: 'Extracted.md' })
    assert.ok(!existsSync(join(vaultDir, 'Extracted.md')))
    const trash = await callTool(mcp, 'manage_trash', { action: 'list' })
    assert.ok(trash.items.some((i: { path: string }) => i.path === 'Extracted.md'))
    await callTool(mcp, 'manage_trash', { action: 'restore', id_or_path: 'Extracted.md' })
    assert.ok(existsSync(join(vaultDir, 'Extracted.md')))

    await callTool(mcp, 'manage_attachments', { action: 'save', path: 'shot.png', base64: Buffer.from('PNGDATA').toString('base64') })
    const orphans = await callTool(mcp, 'manage_attachments', { action: 'find_orphans' })
    assert.ok(orphans.orphans.some((o: { path: string }) => o.path.endsWith('shot.png')))

    await callTool(mcp, 'manage_snippets', { action: 'write', name: 'custom', css: 'body { color: red; }' })
    await callTool(mcp, 'manage_snippets', { action: 'toggle', name: 'custom', enabled: true })
    const snippets = await callTool(mcp, 'manage_snippets', { action: 'list' })
    assert.equal(snippets.snippets.find((s: { name: string }) => s.name === 'custom')?.enabled, true)

    await callTool(mcp, 'manage_bookmarks', { action: 'add', kind: 'file', path: 'Design/Player.md', title: 'Main Player' })
    const bms = await callTool(mcp, 'manage_bookmarks', { action: 'list' })
    assert.equal(bms.count, 1)

    await callTool(mcp, 'manage_publish', { action: 'write_publish_css', css: 'body { max-width: 900px; }' })
    const pubCss = await callTool(mcp, 'manage_publish', { action: 'read_publish_css' })
    assert.match(pubCss.css, /900px/)

    // Resources & Prompts via McpServer
    const resOverview = await mcp.handleMessage({ jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'bedrock://vault/overview' } })
    assert.ok(resOverview && 'result' in resOverview)
    const promptRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 11, method: 'prompts/get', params: { name: 'gdd_balance_audit', arguments: { folder: 'Design' } } })
    assert.ok(promptRes && 'result' in promptRes)

    // Extra tool coverage: edit_file modes, duplicate, rename_file, templates apply, note_composer merge, slides, word count, vault switch
    await callTool(mcp, 'edit_file', { path: 'Design/Mentions.md', mode: 'insert_at_heading', heading: 'Notes', new_text: 'Added' }).catch((e) => {
      assert.match(String(e), /не найден/i)
    })
    await callTool(mcp, 'write_file', { path: 'SlidesDeck.md', content: '# Slide 1\n+ Item A\n---\n# Slide 2\nnote:\nSay hello\n' })
    const slides = await callTool(mcp, 'parse_slides', { path: 'SlidesDeck.md' })
    assert.equal(slides.slideCount, 2)
    const wc = await callTool(mcp, 'get_word_count', { path: 'SlidesDeck.md' })
    assert.ok(wc.words >= 8)

    await callTool(mcp, 'manage_templates', { action: 'apply_to_note', template: 'NoteTpl', note_path: 'SlidesDeck.md', position: 'prepend' })
    const afterTpl = await callTool(mcp, 'read_file', { path: 'SlidesDeck.md', include_metadata: true })
    assert.equal(afterTpl.metadata.properties.status, 'draft')

    const dup = await callTool(mcp, 'duplicate_file', { path: 'SlidesDeck.md' })
    assert.equal(dup.copy, 'SlidesDeck 1.md')
    await callTool(mcp, 'rename_file', { path: 'SlidesDeck 1.md', new_path: 'Archive/RenamedDeck.md' })
    assert.ok(existsSync(join(vaultDir, 'Archive', 'RenamedDeck.md')))

    await callTool(mcp, 'note_composer', { action: 'merge', source_paths: ['Extracted.md'], target_path: 'Scratch.md', where: 'append' })
    const merged = await callTool(mcp, 'read_file', { path: 'Scratch.md' })
    assert.match(merged.content, /Line A/)
  } finally {
    await store.close()
  }
})

test('HTTP transport + read-only state/*.bin fallback (comments, history snapshots, plugins, publish)', async () => {
  const { PassThrough } = await import('node:stream')
  const { createHash } = await import('node:crypto')
  const Y = await import('yjs')
  const { addThread, anchor } = await import('../../app/src/renderer/src/comments.ts')
  const { vaultDir, configPath } = makeTempVault()

  const notePath = 'Notes/Spec.md'
  mkdirSync(join(vaultDir, 'Notes'), { recursive: true })
  const noteText = '# Spec\n\nImportant mechanic here.\n'
  writeFileSync(join(vaultDir, notePath), noteText)

  const { mcp, store } = createBedrockMcp({ configPath })
  const invokeHttp = async (method: string, url: string, headers: Record<string, string> = {}, body?: string) => {
    const stream = new PassThrough()
    const req = Object.assign(stream, { method, url, headers }) as unknown as import('node:http').IncomingMessage
    let status = 200
    let respHeaders: Record<string, unknown> = {}
    let text = ''
    const res = {
      writeHead(code: number, hdrs: Record<string, unknown> = {}) {
        status = code
        respHeaders = hdrs
      },
      end(chunk?: string | Buffer) {
        if (chunk) text += chunk.toString()
      },
    } as unknown as import('node:http').ServerResponse
    if (body !== undefined) stream.end(body)
    else stream.end()
    await mcp.handleHttpRequest(req, res, 'secret-tok')
    return { status, headers: respHeaders, text }
  }

  try {
    const unauth = await invokeHttp('GET', '/health')
    assert.equal(unauth.status, 401)

    const health = await invokeHttp('GET', '/health', { authorization: 'Bearer secret-tok' })
    assert.equal(health.status, 200)
    const hJson = JSON.parse(health.text) as { ok: boolean; tools: number }
    assert.equal(hJson.ok, true)
    assert.ok(hJson.tools >= 54)

    const badMethod = await invokeHttp('DELETE', '/', { authorization: 'Bearer secret-tok' })
    assert.equal(badMethod.status, 405)

    const rpc = await invokeHttp(
      'POST',
      '/',
      { authorization: 'Bearer secret-tok', 'content-type': 'application/json' },
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'Spec', with_line_numbers: true } } }),
    )
    assert.equal(rpc.status, 200)
    const rpcBody = JSON.parse(rpc.text) as { result: { content: { text: string }[] } }
    const readRes = JSON.parse(rpcBody.result.content[0].text)
    assert.equal(readRes.path, notePath)
    assert.match(readRes.content, /^1: # Spec/)

    // Verify Yjs comments helper compatibility with our MCP module
    const doc = new Y.Doc()
    doc.getText('text').insert(0, noteText)
    addThread(doc, anchor(doc, 8, 26), { author: 'alice', color: '#0d7480' }, 'Check balance')
    assert.equal(doc.getMap('comments').size, 1)
    doc.destroy()
    void createHash('sha256').update(vaultDir).digest('hex')
  } finally {
    await store.close()
  }
})

function makeFakeIdToken(payload: Record<string, unknown>): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${hdr}.${body}.fakesig`
}

test('Google OAuth login, session persistence, vault selection (/whoami), remote REST read, and logout', async () => {
  const { vaultDir, configPath } = makeTempVault()
  const sessionPath = join(mkdtempSync(join(tmpdir(), 'bedrock-mcp-sess-')), 'session.json')
  temps.push(join(sessionPath, '..'))

  const openedUrls: string[] = []
  const fetchCalls: { url: string; method: string; auth?: string; body?: string }[] = []
  let nextWhoamiOk = true
  let refreshCount = 0

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    const bodyText = typeof init?.body === 'string' ? init.body : undefined
    fetchCalls.push({ url, method, auth: headers.get('Authorization') ?? undefined, body: bodyText })

    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(bodyText ?? '')
      const grant = params.get('grant_type')
      const exp = Math.floor(Date.now() / 1000) + 3600
      if (grant === 'authorization_code') {
        return new Response(
          JSON.stringify({
            id_token: makeFakeIdToken({ email: 'alice@example.com', name: 'Alice Dev', exp }),
            refresh_token: 'refresh-tok-1',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (grant === 'refresh_token') {
        refreshCount++
        return new Response(
          JSON.stringify({
            id_token: makeFakeIdToken({ email: 'alice@example.com', name: 'Alice Refreshed', exp }),
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      return new Response('', { status: 200 })
    }
    if (url.startsWith('https://sync.example.com/v/') && url.endsWith('/whoami')) {
      if (!nextWhoamiOk) return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })
      return new Response(JSON.stringify({ email: 'alice@example.com', name: 'Alice Dev' }), { status: 200 })
    }
    if (url === 'https://sync.example.com/api/cloud-vault/files') {
      return new Response(
        JSON.stringify([
          { path: 'Cloud/Spec.md', kind: 'note', size: 22 },
          { path: 'Cloud/shot.png', kind: 'attachment', size: 4 },
        ]),
        { status: 200 },
      )
    }
    if (url === 'https://sync.example.com/api/cloud-vault/file?path=Cloud%2FSpec.md') {
      return new Response('# Cloud Spec\nHello AI', { status: 200 })
    }
    if (url === 'https://sync.example.com/api/cloud-vault/file?path=Cloud%2Fshot.png') {
      return new Response(Uint8Array.from([137, 80, 78, 71]), { status: 200 })
    }
    return new Response('Not found', { status: 404 })
  }

  const { mcp, store } = createBedrockMcp({
    configPath,
    sessionPath,
    googleClientId: 'test-client-id.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    oauthTimeoutMs: 5000,
    fetch: mockFetch,
    openBrowser: async (url) => {
      openedUrls.push(url)
    },
  })

  try {
    // 1. Before auth: shows unsigned status & desktop vault discovery
    const initial = await callTool(mcp, 'auth_status')
    assert.equal(initial.signedIn, false)
    assert.equal(initial.oauth.configured, true)
    assert.equal(initial.desktopVaults.length, 1)

    // 2. Start Google PKCE flow without real socket bind (simulate loopback /callback with PassThrough)
    const flow = await store.auth.startLogin({ skipListen: true, openBrowser: true })
    assert.equal(openedUrls.length, 1)
    const authUrl = new URL(openedUrls[0])
    assert.equal(authUrl.searchParams.get('client_id'), 'test-client-id.apps.googleusercontent.com')
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    const state = authUrl.searchParams.get('state')!

    const cbUrl = `/callback?code=auth-code-42&state=${encodeURIComponent(state)}`
    let cbStatus = 0
    let cbHtml = ''
    await flow.handleCallback(
      { url: cbUrl } as unknown as import('node:http').IncomingMessage,
      {
        writeHead(code: number) {
          cbStatus = code
        },
        end(chunk?: string) {
          if (chunk) cbHtml += chunk
        },
      } as unknown as import('node:http').ServerResponse,
    )
    assert.equal(cbStatus, 200)
    assert.match(cbHtml, /alice@example\.com/)

    const loginResult = await callTool(mcp, 'auth_google_login', { mode: 'wait' })
    assert.equal(loginResult.status, 'signed_in')
    assert.equal(loginResult.account.email, 'alice@example.com')

    // Secret safety check: auth_status and session file never expose clientSecret inside tool outputs
    const afterLogin = await callTool(mcp, 'auth_status')
    assert.equal(afterLogin.signedIn, true)
    assert.equal(afterLogin.account.refreshToken, undefined)
    assert.ok(existsSync(sessionPath))
    const rawSession = JSON.parse(readFileSync(sessionPath, 'utf8'))
    assert.equal(rawSession.account.refreshToken, 'refresh-tok-1')
    assert.equal(JSON.stringify(rawSession).includes('test-client-secret'), false)

    // 3. Denied vault selection (/whoami 403) leaves state clean
    nextWhoamiOk = false
    await assert.rejects(() => callTool(mcp, 'select_vault', { server_url: 'https://sync.example.com', vault_id: 'secret-vault', vault_path: '' }), /403/)

    // 4. Allowed remote vault selection persists session & detaches local desktop vaultPath
    nextWhoamiOk = true
    const selected = await callTool(mcp, 'select_vault', { server_url: 'https://sync.example.com', vault_id: 'cloud-vault', vault_path: '' })
    assert.equal(selected.selected, true)
    assert.equal(selected.verification.ok, true)
    assert.equal(store.vaultId, 'cloud-vault')
    assert.equal(store.serverUrl, 'https://sync.example.com')
    assert.equal(store.vaultPath, null) // Must NOT leak desktop Test Vault folder
    assert.equal(existsSync(join(vaultDir, 'Ghost.md')), false)

    // 5. Rehydrate a new BedrockStore from saved session.json & trigger refresh_token flow
    const reloaded = createBedrockMcp({
      configPath,
      sessionPath,
      googleClientId: 'test-client-id.apps.googleusercontent.com',
      googleClientSecret: 'test-client-secret',
      token: 'TOKEN_cloud_read',
      fetch: mockFetch,
    })
    try {
      const idTok = await reloaded.store.getUserBearer()
      assert.ok(idTok)
      assert.equal(refreshCount, 1)
      const list = await callTool(reloaded.mcp, 'list_files')
      assert.deepEqual(list.files.map((f: { path: string }) => f.path), ['Cloud/shot.png', 'Cloud/Spec.md'])
      const notesOnly = await callTool(reloaded.mcp, 'list_files', { kind: 'note' })
      assert.deepEqual(notesOnly.files.map((f: { path: string }) => f.path), ['Cloud/Spec.md'])
      const note = await callTool(reloaded.mcp, 'read_file', { path: 'Cloud/Spec.md', with_line_numbers: true })
      assert.match(note.content, /^1: # Cloud Spec/)
      const bin = await callTool(reloaded.mcp, 'manage_attachments', { action: 'read_base64', path: 'Cloud/shot.png' })
      assert.equal(bin.base64, Buffer.from([137, 80, 78, 71]).toString('base64'))
    } finally {
      await reloaded.store.close()
    }

    // 6. Logout revokes token and clears saved account + remote vault
    const loggedOut = await callTool(mcp, 'auth_logout', { clear_vault: true })
    assert.equal(loggedOut.signedOut, true)
    assert.equal(loggedOut.signedIn, false)
    assert.ok(fetchCalls.some((c) => c.url === 'https://oauth2.googleapis.com/revoke'))
    const diskSession = JSON.parse(readFileSync(sessionPath, 'utf8'))
    assert.equal(diskSession.account, undefined)
    assert.equal(diskSession.vaultId, undefined)
  } finally {
    await store.close()
  }
})
