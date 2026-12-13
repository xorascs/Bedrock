#!/usr/bin/env node
// CLI entry point for @bedrock/mcp: registers TS extension hook first, then starts stdio or Streamable HTTP MCP server.
import './ts-hooks.mjs'

type CliArgs = {
  subcommand?: 'auth' | 'logout' | 'status'
  vaultPath?: string
  vault?: string
  profile?: string
  configPath?: string
  sessionPath?: string
  serverUrl?: string
  vaultId?: string
  token?: string
  userKey?: string
  userName?: string
  unityRoot?: string
  googleClientId?: string
  googleClientSecret?: string
  clearVault: boolean
  force: boolean
  http: boolean
  port: number
  host: string
  httpToken?: string
  help: boolean
}

function parseArgs(argv: string[]): CliArgs {
  let subcommand: CliArgs['subcommand']
  let start = 0
  if (argv[0] === 'auth' || argv[0] === 'login') {
    subcommand = 'auth'
    start = 1
  } else if (argv[0] === 'logout') {
    subcommand = 'logout'
    start = 1
  } else if (argv[0] === 'status') {
    subcommand = 'status'
    start = 1
  }

  const out: CliArgs = {
    subcommand,
    vaultPath: process.env.BEDROCK_VAULT_PATH || undefined,
    vault: process.env.BEDROCK_VAULT || undefined,
    profile: process.env.BEDROCK_PROFILE || undefined,
    configPath: process.env.BEDROCK_CONFIG || undefined,
    sessionPath: process.env.BEDROCK_MCP_SESSION || undefined,
    serverUrl: process.env.BEDROCK_SERVER_URL || undefined,
    vaultId: process.env.BEDROCK_VAULT_ID || undefined,
    token: process.env.BEDROCK_TOKEN || undefined,
    userKey: process.env.BEDROCK_USER_KEY || undefined,
    userName: process.env.BEDROCK_USER || undefined,
    unityRoot: process.env.BEDROCK_UNITY_ROOT || undefined,
    googleClientId: process.env.BEDROCK_GOOGLE_CLIENT_ID || undefined,
    googleClientSecret: process.env.BEDROCK_GOOGLE_CLIENT_SECRET || undefined,
    clearVault: false,
    force: false,
    http: argv.includes('--http'),
    port: Number(process.env.BEDROCK_MCP_PORT || 8788),
    host: process.env.BEDROCK_MCP_HOST || '127.0.0.1',
    httpToken: process.env.BEDROCK_MCP_HTTP_TOKEN || undefined,
    help: false,
  }
  const next = (i: number) => {
    const val = argv[i + 1]
    if (val === undefined) throw new Error(`Missing value after ${argv[i]}`)
    return val
  }
  for (let i = start; i < argv.length; i++) {
    const a = argv[i]
    switch (a) {
      case '-h':
      case '--help':
        out.help = true
        break
      case '--vault-path':
        out.vaultPath = next(i++)
        break
      case '--vault':
        out.vault = next(i++)
        break
      case '--profile':
        out.profile = next(i++)
        break
      case '--config':
        out.configPath = next(i++)
        break
      case '--session':
        out.sessionPath = next(i++)
        break
      case '--server':
        out.serverUrl = next(i++)
        break
      case '--vault-id':
        out.vaultId = next(i++)
        break
      case '--token':
        out.token = next(i++)
        break
      case '--user-key':
        out.userKey = next(i++)
        break
      case '--user':
        out.userName = next(i++)
        break
      case '--unity-root':
        out.unityRoot = next(i++)
        break
      case '--google-client-id':
        out.googleClientId = next(i++)
        break
      case '--google-client-secret':
        out.googleClientSecret = next(i++)
        break
      case '--clear-vault':
        out.clearVault = true
        break
      case '--force':
        out.force = true
        break
      case '--http':
        out.http = true
        break
      case '--port':
        out.port = Number(next(i++))
        break
      case '--host':
        out.host = next(i++)
        break
      case '--http-token':
        out.httpToken = next(i++)
        break
      default:
        if (!a.startsWith('-') && !out.vaultPath) out.vaultPath = a
        break
    }
  }
  return out
}

const HELP = `Bedrock MCP Server (@bedrock/mcp)

Usage:
  node mcp/src/index.ts [options] [vault-path]
  node mcp/src/index.ts auth [options]        Sign in with Google & choose active vault
  node mcp/src/index.ts status [options]      Show auth session & active vault status
  node mcp/src/index.ts logout [--clear-vault] Revoke/clear saved Google MCP session

Options:
  --vault-path <dir>            Explicit local Bedrock/Obsidian vault directory
  --vault <name|id>             Select a vault from Bedrock desktop config.json
  --profile <name>              Bedrock desktop profile (BEDROCK_PROFILE)
  --config <file>               Explicit path to Bedrock config.json
  --session <file>              Explicit path to Bedrock MCP session.json
  --server <url>                Bedrock sync server URL (e.g. http://localhost:8787)
  --vault-id <id>               Vault ID on the sync server (e.g. main)
  --token <token>               Server API token (TOKEN_*) for /api/ fallback
  --user-key <key>              Server user key (USER_*) for live WebSocket CRDT, history, GitHub
  --user <name>                 Agent user name (default: Google profile or "agent")
  --unity-root <dir>            Local Unity project folder for calc export / GDD audit
  --google-client-id <id>       Google OAuth Client ID override (or BEDROCK_GOOGLE_CLIENT_ID)
  --google-client-secret <sec>  Google OAuth Client Secret override
  --clear-vault                 With logout: also clear selected serverUrl/vaultId/vaultPath
  --force                       With auth: force fresh Google sign-in
  --http                        Run Streamable HTTP MCP server instead of stdio
  --port <port>                 HTTP port (default: 8788)
  --host <host>                 HTTP host (default: 127.0.0.1)
  --http-token <secret>         Optional Bearer token required for HTTP requests
`

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  process.stderr.write(HELP)
  process.exit(0)
}

if (!args.http && !args.subcommand) {
  // Never let stray console.log calls corrupt MCP NDJSON frames on stdout.
  console.log = (...items: unknown[]) => console.error(...items)
}

const { createBedrockMcp } = await import('./resources.ts')
const { mcp, store } = createBedrockMcp(args)

const shutdown = async () => {
  await store.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

if (args.subcommand === 'status') {
  const acct = store.auth.getSession().account
  const oauth = store.auth.getOAuthConfig()
  console.log(
    JSON.stringify(
      {
        signedIn: store.auth.isSignedIn(),
        account: acct ? { email: acct.email, name: acct.name } : null,
        oauthConfigured: Boolean(oauth.clientId),
        oauthSource: oauth.source,
        sessionPath: store.auth.sessionPath,
        activeVault: {
          vaultId: store.vaultId,
          serverUrl: store.serverUrl,
          vaultPath: store.vaultPath,
          capabilities: { localDisk: store.hasLocal, restApi: store.hasRest, websocketCrdt: store.hasSync },
        },
        desktopVaults: store.listConfiguredVaults().vaults.map((v) => ({
          id: v.id,
          label: v.label,
          vaultId: v.vaultId,
          serverUrl: v.serverUrl ?? null,
          vaultPath: v.vaultPath,
        })),
      },
      null,
      2,
    ),
  )
  await store.close()
  process.exit(0)
}

if (args.subcommand === 'logout') {
  await store.close()
  await store.auth.logout({ clearVault: args.clearVault })
  console.log(args.clearVault ? 'Вышли из Google-аккаунта и очистили выбранное хранилище.' : 'Вышли из Google-аккаунта (сессия удалена).')
  process.exit(0)
}

if (args.subcommand === 'auth') {
  const { createInterface } = await import('node:readline/promises')
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null
  try {
    const existing = store.auth.getSession().account
    let needLogin = !store.auth.isSignedIn() || args.force
    if (existing && !args.force && rl) {
      const ans = (await rl.question(`Уже выполнен вход как ${existing.name} (${existing.email}). Войти заново? [y/N]: `)).trim().toLowerCase()
      needLogin = ans === 'y' || ans === 'yes' || ans === 'д' || ans === 'да'
    }
    if (needLogin) {
      console.log('Открываю браузер для входа через Google...')
      const flow = await store.auth.startLogin({ clientId: args.googleClientId, clientSecret: args.googleClientSecret })
      console.log(`Ссылка для входа: ${flow.authUrl}`)
      const loginRes = await flow.waitForCompletion()
      console.log(`Вход выполнен: ${loginRes.account.name} <${loginRes.account.email}>`)
    } else if (existing) {
      console.log(`Используется сохранённый аккаунт: ${existing.name} <${existing.email}>`)
    }

    if (args.vault || args.vaultId || args.vaultPath) {
      const sel = await store.selectVault({
        vault: args.vault,
        vaultId: args.vaultId,
        serverUrl: args.serverUrl,
        vaultPath: args.vaultPath,
        unityRoot: args.unityRoot,
      })
      console.log(`Выбрано хранилище: ${store.vaultId ?? store.vaultPath}${sel.whoami?.user?.email ? ` (доступ подтверждён: ${sel.whoami.user.email})` : ''}`)
    } else if (rl) {
      const vaults = store.listConfiguredVaults().vaults
      const oauth = store.auth.getOAuthConfig()
      if (vaults.length) {
        console.log('\nХранилища из десктопного Bedrock:')
        vaults.forEach((v, idx) => {
          console.log(`  [${idx + 1}] ${v.label} (vaultId: ${v.vaultId}, сервер: ${v.serverUrl ?? 'локально'}, папка: ${v.vaultPath})`)
        })
        console.log('  [R] Подключить удалённое хранилище по serverUrl + vaultId')
        if (store.vaultId || store.vaultPath) console.log('  [Enter] Оставить текущее')
        const choice = (await rl.question('\nВыберите номер или действие: ')).trim()
        const num = Number(choice)
        if (choice && Number.isInteger(num) && num >= 1 && num <= vaults.length) {
          const sel = await store.selectVault({ vault: vaults[num - 1].id })
          console.log(
            `Выбрано хранилище "${vaults[num - 1].label}"${sel.whoami?.user?.email ? ` (доступ подтверждён: ${sel.whoami.user.email})` : ''}`,
          )
        } else if (choice.toLowerCase() === 'r') {
          const defServer = store.serverUrl || oauth.defaultServerUrl || ''
          const srv = (await rl.question(`URL сервера [${defServer}]: `)).trim() || defServer
          const vid = (await rl.question(`Vault ID [${store.vaultId ?? 'main'}]: `)).trim() || store.vaultId || 'main'
          const local = (await rl.question('Локальная папка (необязательно, Enter = только облако): ')).trim()
          const sel = await store.selectVault({ serverUrl: srv, vaultId: vid, vaultPath: local || '' })
          console.log(`Подключено удалённое хранилище "${vid}"${sel.whoami?.user?.email ? ` (доступ подтверждён: ${sel.whoami.user.email})` : ''}`)
        }
      } else {
        const defServer = store.serverUrl || oauth.defaultServerUrl || ''
        const srv = (await rl.question(`URL сервера Bedrock [${defServer}]: `)).trim() || defServer
        const vid = (await rl.question(`Vault ID [${store.vaultId ?? 'main'}]: `)).trim() || store.vaultId || 'main'
        const local = (await rl.question('Локальная папка (необязательно, Enter = только облако): ')).trim()
        const sel = await store.selectVault({ serverUrl: srv, vaultId: vid, vaultPath: local || '' })
        console.log(`Подключено хранилище "${vid}"${sel.whoami?.user?.email ? ` (доступ подтверждён: ${sel.whoami.user.email})` : ''}`)
      }
    }
    console.log(`Сессия сохранена в: ${store.auth.sessionPath}`)
  } finally {
    rl?.close()
    await store.close()
  }
  process.exit(0)
}

if (args.http) {
  const srv = await mcp.serveHttp({
    port: args.port,
    host: args.host,
    token: args.httpToken,
    onClose: () => store.close(),
  })
  console.error(`Bedrock MCP listening on http://${args.host}:${(srv.address() as { port: number }).port}/`)
} else {
  mcp.serveStdio(process.stdin, process.stdout, () => void store.close())
}
