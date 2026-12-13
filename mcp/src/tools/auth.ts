// Authentication and vault-selection tools: Google PKCE OAuth, session status, vault picker, and logout.
import { verifyVaultAccess } from '../google-auth.ts'
import { type ToolDefinition } from '../protocol.ts'
import { isLocalDevServer, type BedrockStore } from '../vault-store.ts'
import { bool, enumProp, jsonOut, optBool, optStr, schema, str } from './helpers.ts'

function sanitizeAccount(store: BedrockStore) {
  const acct = store.auth.getSession().account
  if (!acct) return null
  return {
    email: acct.email,
    name: acct.name,
    ...(acct.picture ? { picture: acct.picture } : {}),
  }
}

function buildStatusPayload(store: BedrockStore, verifyResult?: unknown) {
  const cfg = store.auth.getOAuthConfig()
  const session = store.auth.getSession()
  const desktop = store.listConfiguredVaults()
  return {
    signedIn: store.auth.isSignedIn(),
    account: sanitizeAccount(store),
    oauth: {
      configured: Boolean(cfg.clientId),
      source: cfg.source,
      defaultServerUrl: cfg.defaultServerUrl ?? null,
    },
    sessionPath: store.auth.sessionPath,
    sessionUpdatedAt: session.updatedAt ?? null,
    activeVault: {
      vaultId: store.vaultId,
      serverUrl: store.serverUrl,
      vaultPath: store.vaultPath,
      unityRoot: store.unityRoot,
      userName: store.userName,
      capabilities: {
        localDisk: store.hasLocal,
        restApi: store.hasRest,
        websocketCrdt: store.hasSync,
      },
    },
    desktopVaults: desktop.vaults.map((v) => ({
      id: v.id,
      label: v.label,
      vaultId: v.vaultId,
      serverUrl: v.serverUrl ?? null,
      vaultPath: v.vaultPath,
      userName: v.userName,
      unityRoot: v.unityRoot ?? null,
    })),
    ...(verifyResult !== undefined ? { serverVerification: verifyResult } : {}),
  }
}

export function authTools(store: BedrockStore): ToolDefinition[] {
  return [
    {
      name: 'auth_status',
      description:
        'Проверяет статус авторизации Google для MCP, текущее выбранное хранилище (serverUrl, vaultId, vaultPath) и список хранилищ из десктопного Bedrock.',
      inputSchema: schema({
        verify: bool('Если true — дополнительно проверяет доступ к активному хранилищу через GET /v/<vaultId>/whoami'),
      }),
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const verify = optBool(args, 'verify') ?? false
        let verifyResult: unknown
        if (verify && store.serverUrl && store.vaultId) {
          const bearer = await store.getUserBearer().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
          if (typeof bearer === 'object' && bearer && 'error' in bearer) {
            verifyResult = { ok: false, status: 401, error: bearer.error }
          } else {
            verifyResult = await verifyVaultAccess(store.serverUrl, store.vaultId, bearer, {
              devUser: isLocalDevServer(store.serverUrl) ? store.userName : undefined,
            })
          }
        }
        return jsonOut(buildStatusPayload(store, verifyResult))
      },
    },
    {
      name: 'auth_google_login',
      description:
        'Подключает Google-аккаунт для Bedrock MCP через системный браузер (OAuth PKCE). После входа можно сразу или следующим шагом выбрать хранилище через select_vault.',
      inputSchema: schema({
        mode: enumProp(
          ['wait', 'start'],
          'wait (по умолчанию) = открыть браузер и дождаться завершения входа; start = открыть браузер, вернуть authUrl и не блокироваться (далее вызови mode="wait")',
        ),
        server_url: str('Необязательный URL сервера Bedrock (будет сохранён в сессии)'),
        vault_id: str('Необязательный ID хранилища на сервере; если указан вместе с server_url (или дефолтным сервером), сразу проверит доступ и выберет его'),
        vault: str('Необязательно: id или label хранилища из конфигурации десктопа для автоматического выбора после входа'),
        client_id: str('Необязательный Google OAuth Client ID (если не задан через BEDROCK_GOOGLE_CLIENT_ID / app/.env.local)'),
        client_secret: str('Необязательный Google OAuth Client Secret'),
        lang: enumProp(['ru', 'en'], 'Язык страницы подтверждения в браузере (по умолчанию ru)'),
      }),
      handler: async (args) => {
        const mode = (optStr(args, 'mode') as 'wait' | 'start' | undefined) ?? 'wait'
        const serverUrl = optStr(args, 'server_url')
        const vaultId = optStr(args, 'vault_id')
        const vault = optStr(args, 'vault')
        const clientId = optStr(args, 'client_id')
        const clientSecret = optStr(args, 'client_secret')
        const lang = (optStr(args, 'lang') as 'ru' | 'en' | undefined) ?? 'ru'

        if (mode === 'start') {
          const flow = await store.auth.startLogin({ clientId, clientSecret, lang })
          if (serverUrl) store.auth.saveSelection({ serverUrl })
          return jsonOut({
            status: 'pending',
            authUrl: flow.authUrl,
            redirectUri: flow.redirectUri,
            message: 'Браузер открыт для входа через Google. Когда пользователь подтвердит вход, вызови auth_google_login(mode="wait") и затем select_vault.',
          })
        }

        const pending = store.auth.getPendingLogin()
        const result = pending
          ? await pending.waitForCompletion().finally(() => {
              store.auth.consumeCompletedLogin()
            })
          : (store.auth.consumeCompletedLogin() ?? (await store.auth.login({ clientId, clientSecret, lang })))

        if (vault || vaultId || serverUrl) {
          if (vault || vaultId) {
            const sel = await store.selectVault({ vault, vaultId, serverUrl })
            return jsonOut({
              status: 'signed_in_and_selected',
              expiresAt: result.expires,
              verification: sel.whoami ?? null,
              ...buildStatusPayload(store),
            })
          }
          if (serverUrl) store.auth.saveSelection({ serverUrl })
        }

        await store.reloadContext()
        return jsonOut({
          status: 'signed_in',
          expiresAt: result.expires,
          nextStep: 'Теперь вызови select_vault (выбери vault из desktopVaults или передай server_url + vault_id).',
          ...buildStatusPayload(store),
        })
      },
    },
    {
      name: 'select_vault',
      description:
        'Выбирает активное хранилище Bedrock для MCP (локальное из десктопа, удалённое с сервера по vault_id + server_url, или локальную папку) и сохраняет выбор в сессии. При наличии авторизации проверяет права на сервере через /whoami.',
      inputSchema: schema({
        vault: str('ID, vaultId или название (label) хранилища из десктопной конфигурации Bedrock'),
        vault_id: str('Идентификатор хранилища на сервере Bedrock (например main или UUID)'),
        server_url: str('URL сервера Bedrock (если не указан — берётся из десктопной записи, текущей сессии или VITE_DEFAULT_SERVER)'),
        vault_path: str('Путь к локальной папке хранилища; передайте пустую строку "", чтобы работать только с удалённым сервером без локального диска'),
        unity_root: str('Необязательный путь к локальному Unity-проекту'),
        verify: bool('Проверять ли доступ к серверу через GET /v/<vault_id>/whoami (по умолчанию true)'),
      }),
      handler: async (args) => {
        const res = await store.selectVault({
          vault: optStr(args, 'vault'),
          vaultId: optStr(args, 'vault_id'),
          serverUrl: optStr(args, 'server_url'),
          vaultPath: optStr(args, 'vault_path'),
          unityRoot: optStr(args, 'unity_root'),
          verify: optBool(args, 'verify') ?? true,
        })
        return jsonOut({
          selected: true,
          ...(res.whoami ? { verification: res.whoami } : {}),
          ...buildStatusPayload(store),
        })
      },
    },
    {
      name: 'auth_logout',
      description: 'Выходит из Google-аккаунта в Bedrock MCP и удаляет refresh token из локальной сессии (опционально очищает выбранное хранилище).',
      inputSchema: schema({
        clear_vault: bool('Если true — также сбрасывает сохранённый выбор serverUrl/vaultId/vaultPath из сессии'),
      }),
      annotations: { destructiveHint: true },
      handler: async (args) => {
        const clearVault = optBool(args, 'clear_vault') ?? false
        await store.close()
        await store.auth.logout({ clearVault })
        await store.reloadContext()
        return jsonOut({
          signedOut: true,
          clearedVault: clearVault,
          ...buildStatusPayload(store),
        })
      },
    },
  ]
}
