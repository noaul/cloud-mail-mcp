import type { Env } from './store'

// Mainstream web/cloud AI agent origins that may call /mcp from a browser context.
// Non-browser / server-to-server MCP clients omit the Origin header and are always allowed.
export const DEFAULT_MCP_ORIGINS: readonly string[] = [
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://claude.ai',
  'https://agent.meta.ai',
  'https://www.meta.ai',
  'https://meta.ai',
  'https://muse.meta.ai',
  'https://www.perplexity.ai',
  'https://perplexity.ai',
  'https://poe.com',
  'https://manus.im',
  'https://app.manus.im',
  'https://copilot.microsoft.com',
  'https://github.com',
  'https://cursor.com',
  'https://app.cursor.com',
  'https://www.coze.com',
  'https://www.coze.cn',
  'https://dify.ai',
  'https://cloud.dify.ai',
  'https://lobechat.com',
  'https://chat.deepseek.com',
  'https://kimi.moonshot.cn',
  'https://kimi.com',
  'https://www.kimi.com',
  'https://chat.qwen.ai',
  'https://tongyi.aliyun.com',
  'https://yuanbao.tencent.com',
  'https://chatglm.cn',
  'https://www.doubao.com',
]

function parseExtraOrigins(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  const out: string[] = []
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'https:' && parsed.pathname === '/' && !parsed.search && !parsed.hash) {
        out.push(parsed.origin)
      }
    } catch {
      // ignore malformed extra origin entries
    }
  }
  return out
}

export function isAllowedMcpOrigin(
  originHeader: string | null,
  currentOrigin: string,
  extraOriginsEnv?: string,
): boolean {
  if (!originHeader) return true
  if (originHeader === currentOrigin) return true
  if (DEFAULT_MCP_ORIGINS.includes(originHeader)) return true
  if (extraOriginsEnv && parseExtraOrigins(extraOriginsEnv).includes(originHeader)) return true
  return false
}

const OPTIONAL_METADATA_FIELDS = new Set([
  'client_id',
  'client_name',
  'client_uri',
  'logo_uri',
  'policy_uri',
  'tos_uri',
  'jwks_uri',
  'contacts',
  'grant_types',
  'response_types',
  'token_endpoint_auth_method',
  'token_endpoint_auth_methods_supported',
  'token_endpoint_auth_signing_alg',
  'token_endpoint_auth_signing_alg_values_supported',
])

const I18N_BASE_FIELDS = new Set(['client_name', 'client_uri', 'logo_uri', 'tos_uri', 'policy_uri'])

function isOptionalField(key: string): boolean {
  if (OPTIONAL_METADATA_FIELDS.has(key)) return true
  const hash = key.indexOf('#')
  return hash > 0 && I18N_BASE_FIELDS.has(key.slice(0, hash))
}

function isBlankOrNull(value: unknown): boolean {
  return value === null || (typeof value === 'string' && value.trim() === '')
}

// Normalize RFC 7591 client registration payloads so harmless client quirks
// (null/empty optional URLs, extra response_types) are not rejected by strict validation.
export async function normalizeDcrRequest(
  req: Request,
): Promise<{ request: Request; keys: string[] }> {
  if (req.method !== 'POST') return { request: req, keys: [] }
  const contentLength = parseInt(req.headers.get('Content-Length') || '0', 10)
  if (contentLength > 1048576) return { request: req, keys: [] }

  const rawText = await req.clone().text().catch(() => null)
  if (rawText === null || rawText.length > 1048576) return { request: req, keys: [] }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { request: req, keys: [] }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { request: req, keys: [] }
  }

  const input = parsed as Record<string, unknown>
  const keys = Object.keys(input).slice(0, 30)
  const cleaned: Record<string, unknown> = { ...input }
  let mutated = false

  for (const [key, value] of Object.entries(input)) {
    if (isOptionalField(key) && isBlankOrNull(value)) {
      delete cleaned[key]
      mutated = true
    }
  }

  if (Array.isArray(cleaned.contacts)) {
    const filtered = cleaned.contacts.filter((v) => typeof v === 'string' && v.trim() !== '')
    if (filtered.length !== cleaned.contacts.length) {
      if (filtered.length) cleaned.contacts = filtered
      else delete cleaned.contacts
      mutated = true
    }
  }

  if (Array.isArray(cleaned.grant_types) && cleaned.grant_types.length === 0) {
    delete cleaned.grant_types
    mutated = true
  }

  if (Array.isArray(cleaned.response_types)) {
    if (cleaned.response_types.length === 0) {
      delete cleaned.response_types
      mutated = true
    } else if (
      cleaned.response_types.every((v) => typeof v === 'string') &&
      cleaned.response_types.includes('code') &&
      cleaned.response_types.length > 1
    ) {
      cleaned.response_types = ['code']
      mutated = true
    }
  }

  if (!mutated) return { request: req, keys }

  const headers = new Headers(req.headers)
  headers.delete('content-length')
  headers.set('content-type', 'application/json')
  return {
    request: new Request(req.url, {
      method: req.method,
      headers,
      body: JSON.stringify(cleaned),
    }),
    keys,
  }
}

function safeToken(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[^a-zA-Z0-9_.:#-]/g, '_')
    .slice(0, maxLen)
}

export function formatOAuthErrorTool(
  endpoint: 'register' | 'token' | 'authorize',
  status: number,
  errorCode: string,
  reason?: string,
  keys?: string[],
): string {
  const parts = [`oauth.${endpoint}`, String(status), safeToken(errorCode || 'error', 36)]
  if (reason) parts.push(safeToken(reason, 36))
  let tag = parts.join(':')
  if (keys?.length) {
    const keyList = keys
      .slice(0, 12)
      .map((k) => safeToken(k, 24))
      .join(',')
    tag += `[${keyList}]`
  }
  return tag.slice(0, 180)
}

export interface OAuthCleanupResult {
  removedClients: number
  keptClients: number
}

// Deletes dynamically registered OAuth clients in OAUTH_KV that have zero active grants.
// Never touches clients with active grants or D1 authorized client policies.
export async function cleanupUnapprovedOAuthClients(
  env: Pick<Env, 'OAUTH_KV'>,
  opts: { minAgeSeconds?: number } = {},
): Promise<OAuthCleanupResult> {
  const kv = env.OAUTH_KV
  if (!kv || typeof kv.list !== 'function') {
    return { removedClients: 0, keptClients: 0 }
  }

  const activeClientIds = new Set<string>()
  let grantCursor: string | undefined
  do {
    const page = await kv.list({ prefix: 'grant:', cursor: grantCursor })
    const values = await Promise.all(
      page.keys.map((k) => kv.get<{ clientId?: string }>(k.name, { type: 'json' }).catch(() => null)),
    )
    for (const grant of values) {
      if (grant?.clientId) activeClientIds.add(grant.clientId)
    }
    grantCursor = page.list_complete ? undefined : page.cursor
  } while (grantCursor)

  const minAgeSeconds = opts.minAgeSeconds ?? 0
  const nowSec = Math.floor(Date.now() / 1000)
  let removedClients = 0
  let keptClients = 0
  let clientCursor: string | undefined

  do {
    const page = await kv.list({ prefix: 'client:', cursor: clientCursor })
    for (const key of page.keys) {
      const clientId = key.name.slice('client:'.length)
      if (!clientId || activeClientIds.has(clientId)) {
        keptClients++
        continue
      }
      if (minAgeSeconds > 0) {
        const record = await kv
          .get<{ registrationDate?: number }>(key.name, { type: 'json' })
          .catch(() => null)
        const registeredAt = Number(record?.registrationDate ?? 0)
        if (registeredAt > 0 && nowSec - registeredAt < minAgeSeconds) {
          keptClients++
          continue
        }
      }
      await kv.delete(key.name)
      removedClients++
    }
    clientCursor = page.list_complete ? undefined : page.cursor
  } while (clientCursor)

  return { removedClients, keptClients }
}
