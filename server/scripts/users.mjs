// Personal access keys and API tokens for the deployed server.
//   npm run user:add -w server -- alice [--read-only]   prints alice's key (shown once), stores its SHA-256 as secret USER_alice
//   npm run user:remove -w server -- alice              revokes it (open connections end when they reconnect)
//   npm run user:list -w server
//   npm run token:add -w server -- zapier [--read-only] the same for REST API / MCP tokens (secret TOKEN_zapier)
//   npm run token:remove -w server -- zapier
//   npm run token:list -w server
//   npm run google:add -w server -- alice alice@gmail.com [--read-only] [--vaults main]   lets this Google account sign in (secret GOOGLE_alice)
//   npm run google:remove -w server -- alice
//   npm run google:list -w server
//   npm run admin:set -w server -- owner@gmail.com[,coowner@gmail.com]                    enables the in-app Admin panel for these Google emails (secret ADMIN_EMAILS)
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const readOnly = args.includes('--read-only')
// --vaults main,docs: the key opens only these vaults (without it: every vault on this server)
const vaultsAt = args.indexOf('--vaults')
const vaults = vaultsAt >= 0 ? (args[vaultsAt + 1] ?? '').split(',').map((v) => v.trim()).filter(Boolean) : null
if (vaults && (!vaults.length || vaults.some((v) => !/^[\w-]{1,64}$/.test(v)))) {
  console.error('--vaults: имена хранилищ через запятую, например --vaults main,docs')
  process.exit(1)
}
const [kind, command, name, email] = args.filter((a, i) => a !== '--read-only' && (vaultsAt < 0 || (i !== vaultsAt && i !== vaultsAt + 1)))
const prefix = kind === 'token' ? 'TOKEN_' : kind === 'google' ? 'GOOGLE_' : 'USER_'
const what = kind === 'token' ? 'Токен' : 'Ключ'
const wrangler = fileURLToPath(new URL('../../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const cwd = fileURLToPath(new URL('..', import.meta.url))
const run = (argv, input) =>
  spawnSync(process.execPath, [wrangler, ...argv], { cwd, input, encoding: 'utf8', stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })

if (kind === 'admin' && command === 'set') {
  const emails = (name ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  if (!emails.length || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
    console.error('Пример: npm run admin:set -w server -- owner@gmail.com')
    process.exit(1)
  }
  const result = run(['secret', 'put', 'ADMIN_EMAILS'], emails.join(','))
  if (result.status !== 0) process.exit(result.status ?? 1)
  console.log(`\nАдмин-панель включена для: ${emails.join(', ')}.`)
  process.exit(0)
}

if (command !== 'list' && !/^[A-Za-z0-9_]{1,40}$/.test(name ?? '')) {
  console.error(`Имя: латиница, цифры и _, до 40 символов. Пример: npm run ${kind}:add -w server -- alice`)
  process.exit(1)
}

if (kind === 'google' && command === 'add') {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? '')) {
    console.error('Пример: npm run google:add -w server -- alice alice@gmail.com')
    process.exit(1)
  }
  const result = run(['secret', 'put', `${prefix}${name}`], `${readOnly ? 'ro:' : ''}${email.toLowerCase()}${vaults ? `@${vaults.join(',')}` : ''}`)
  if (result.status !== 0) process.exit(result.status ?? 1)
  console.log(`
${email} может входить через Google как ${name}${readOnly ? ' (только чтение)' : ''}${vaults ? ` (хранилища: ${vaults.join(', ')})` : ''}.`)
} else if (command === 'add') {
  const key = randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(key).digest('hex')
  const result = run(['secret', 'put', `${prefix}${name}`], `${readOnly ? 'ro:' : ''}${hash}${vaults ? `@${vaults.join(',')}` : ''}`)
  if (result.status !== 0) process.exit(result.status ?? 1)
  const where =
    kind === 'token'
      ? 'Заголовок запросов к /api/<хранилище>/ и /mcp/<хранилище>: Authorization: Bearer <токен>.'
      : 'В Bedrock: Настройки подключения → «Ключ доступа».'
  console.log(`\n${what} для ${name}${readOnly ? ' (только чтение)' : ''}${vaults ? ` (хранилища: ${vaults.join(', ')})` : ''} (покажется один раз, передайте его лично):\n\n  ${key}\n\n${where}`)
} else if (command === 'remove') {
  const result = run(['secret', 'delete', `${prefix}${name}`], 'y\n')
  process.stdout.write(result.stdout ?? '')
  process.exit(result.status ?? 1)
} else if (command === 'list') {
  const result = run(['secret', 'list', '--format', 'json'])
  if (result.status !== 0) process.exit(result.status ?? 1)
  const names = JSON.parse(result.stdout).map((s) => s.name).filter((n) => n.startsWith(prefix) && n !== 'GOOGLE_CLIENT_ID').map((n) => n.slice(prefix.length))
  console.log(names.length ? names.join('\n') : 'Пока никого нет')
} else {
  console.error('Команды: add <имя> [--read-only] [--vaults main,docs], remove <имя>, list')
  process.exit(1)
}
