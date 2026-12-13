// Zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 server over stdio (NDJSON) and Streamable HTTP.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type JsonSchema = {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
}

export type ToolResultContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export type ToolDefinition = {
  name: string
  description: string
  inputSchema: JsonSchema
  annotations?: {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  handler: (args: Record<string, unknown>) => Promise<string | { text: string; content?: ToolResultContent[] }> | string | { text: string; content?: ToolResultContent[] }
}

export type ResourceDefinition = {
  uri: string
  name: string
  description: string
  mimeType: string
  read: () => Promise<string> | string
}

export type PromptArgument = {
  name: string
  description: string
  required?: boolean
}

export type PromptDefinition = {
  name: string
  description: string
  arguments?: PromptArgument[]
  get: (args: Record<string, string>) => Promise<{ description?: string; messages: { role: 'user' | 'assistant'; content: { type: 'text'; text: string } }[] }> | { description?: string; messages: { role: 'user' | 'assistant'; content: { type: 'text'; text: string } }[] }
}

export class ToolError extends Error {
  constructor(message: string) {
    super(message)
  }
}

export type McpRegistry = {
  name: string
  version: string
  instructions: string
  tools: ToolDefinition[]
  resources: ResourceDefinition[]
  prompts: PromptDefinition[]
}

type JsonRpcReq = {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: Record<string, unknown>
}

const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05'])

export class McpServer {
  private readonly toolsByName = new Map<string, ToolDefinition>()
  private readonly resourcesByUri = new Map<string, ResourceDefinition>()
  private readonly promptsByName = new Map<string, PromptDefinition>()
  private readonly registry: McpRegistry

  constructor(registry: McpRegistry) {
    this.registry = registry
    for (const t of registry.tools) this.toolsByName.set(t.name, t)
    for (const r of registry.resources) this.resourcesByUri.set(r.uri, r)
    for (const p of registry.prompts) this.promptsByName.set(p.name, p)
  }

  /** Handles one parsed JSON-RPC 2.0 payload; returns null for notifications (no response required). */
  async handleMessage(raw: unknown): Promise<Record<string, unknown> | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
    }
    const msg = raw as JsonRpcReq
    if (typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32600, message: 'Invalid Request: missing method' } }
    }
    const hasId = msg.id !== undefined && msg.id !== null
    if (!hasId) {
      // JSON-RPC notifications (e.g. notifications/initialized, notifications/cancelled) get no reply.
      return null
    }
    const id = msg.id as string | number
    const p = msg.params && typeof msg.params === 'object' ? msg.params : {}

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const err = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })

    try {
      switch (msg.method) {
        case 'initialize': {
          const clientVer = typeof p.protocolVersion === 'string' ? p.protocolVersion : '2025-06-18'
          return ok({
            protocolVersion: SUPPORTED_VERSIONS.has(clientVer) ? clientVer : '2025-06-18',
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: { name: this.registry.name, version: this.registry.version },
            instructions: this.registry.instructions,
          })
        }
        case 'ping':
          return ok({})
        case 'tools/list':
          return ok({
            tools: this.registry.tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              ...(t.annotations ? { annotations: t.annotations } : {}),
            })),
          })
        case 'tools/call': {
          const name = typeof p.name === 'string' ? p.name : ''
          const tool = this.toolsByName.get(name)
          if (!tool) return err(-32602, `Unknown tool: ${name}`)
          const args = p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments) ? (p.arguments as Record<string, unknown>) : {}
          try {
            const out = await tool.handler(args)
            if (typeof out === 'string') return ok({ content: [{ type: 'text', text: out }] })
            return ok({ content: out.content ?? [{ type: 'text', text: out.text }] })
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e)
            return ok({ content: [{ type: 'text', text: message }], isError: true })
          }
        }
        case 'resources/list':
          return ok({
            resources: this.registry.resources.map((r) => ({
              uri: r.uri,
              name: r.name,
              description: r.description,
              mimeType: r.mimeType,
            })),
          })
        case 'resources/read': {
          const uri = typeof p.uri === 'string' ? p.uri : ''
          const res = this.resourcesByUri.get(uri)
          if (!res) return err(-32002, `Resource not found: ${uri}`)
          const text = await res.read()
          return ok({ contents: [{ uri: res.uri, mimeType: res.mimeType, text }] })
        }
        case 'prompts/list':
          return ok({
            prompts: this.registry.prompts.map((pr) => ({
              name: pr.name,
              description: pr.description,
              ...(pr.arguments?.length ? { arguments: pr.arguments } : {}),
            })),
          })
        case 'prompts/get': {
          const name = typeof p.name === 'string' ? p.name : ''
          const prompt = this.promptsByName.get(name)
          if (!prompt) return err(-32602, `Unknown prompt: ${name}`)
          const rawArgs = p.arguments && typeof p.arguments === 'object' ? (p.arguments as Record<string, unknown>) : {}
          const args = Object.fromEntries(Object.entries(rawArgs).map(([k, v]) => [k, v == null ? '' : String(v)]))
          return ok(await prompt.get(args))
        }
        default:
          return err(-32601, `Method not found: ${msg.method}`)
      }
    } catch (e) {
      return err(-32603, e instanceof Error ? e.message : String(e))
    }
  }

  /** Runs NDJSON MCP transport on a readable/writable stream pair (defaults to process.stdin/stdout). */
  serveStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
    onClose?: () => void | Promise<void>,
  ): void {
    let buffer = ''
    let queue = Promise.resolve()

    const processLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n')
        return
      }
      queue = queue.then(async () => {
        const res = await this.handleMessage(parsed)
        if (res) output.write(JSON.stringify(res) + '\n')
      })
    }

    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        processLine(line)
      }
    })
    input.on('end', () => {
      if (buffer.trim()) processLine(buffer)
      void queue.finally(() => onClose?.())
    })
  }

  /** Runs Streamable HTTP MCP transport on 127.0.0.1:<port> (optional bearer token). */
  serveHttp(opts: { port: number; host?: string; token?: string; onClose?: () => void | Promise<void> }): Promise<Server> {
    const host = opts.host ?? '127.0.0.1'
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      void this.handleHttpRequest(req, res, opts.token)
    })
    server.on('close', () => void opts.onClose?.())
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(opts.port, host, () => resolve(server))
    })
  }

  async handleHttpRequest(req: IncomingMessage, res: ServerResponse, token?: string) {
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, name: this.registry.name, version: this.registry.version, tools: this.registry.tools.length }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, GET' })
      res.end('Method Not Allowed')
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > 16 * 1024 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }))
        return
      }
      chunks.push(chunk as Buffer)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
      return
    }
    const reply = await this.handleMessage(parsed)
    if (!reply) {
      res.writeHead(202)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(reply))
  }
}
