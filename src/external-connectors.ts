import { z } from 'zod/v3'
import { resolveSites } from './sites'
import { ensure, type Env, Problem } from './store'

export type ExternalInstance = 'cn' | 'global'

export const EXTERNAL_INSTANCES: readonly ExternalInstance[] = ['cn', 'global']
export const DAMAIL_ALL_SCOPES = ['read', 'organize', 'draft', 'send', 'automation'] as const
export const DAMAIL_KEY_REGEX = /^dm_\S{16,}$/
const REQUEST_TIMEOUT_MS = 15_000

export interface ExternalConnectorStatus {
  instance: ExternalInstance
  origin: string
  defaultOrigin: string
  customOrigin: boolean
  configured: boolean
  source: 'db' | 'env' | 'none'
  keyPreview: string
  hasEnvFallback: boolean
  updated: number | null
}

type ConnectorRow = {
  instance: ExternalInstance
  origin: string | null
  api_key: string | null
  updated: number
}

export const externalInstanceSchema = z.enum(['cn', 'global'])

export function normalizeConnectorOrigin(raw: string | undefined | null): string | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Problem('站点地址格式无效，请填写完整的 https:// 域名', 400)
  }
  ensure(
    parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/' &&
      !parsed.search &&
      !parsed.hash,
    '站点地址必须为不含路径、参数或凭证的 https:// 源地址',
    400,
  )
  return parsed.origin
}

function safeOriginFromRow(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    return normalizeConnectorOrigin(raw)
  } catch {
    return null
  }
}

function previewKey(key: string | null): string {
  if (!key) return ''
  return key.length > 10 ? `${key.slice(0, 10)}…` : 'dm_…'
}

function envKeyFor(env: Env, instance: ExternalInstance): string | null {
  const raw = instance === 'cn' ? env.DAMAIL_CN_KEY : env.DAMAIL_GLOBAL_KEY
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed ? trimmed : null
}

async function loadConnectorRows(db: D1Database | undefined): Promise<Map<ExternalInstance, ConnectorRow>> {
  const map = new Map<ExternalInstance, ConnectorRow>()
  if (!db) return map
  try {
    const res = await db
      .prepare('SELECT instance, origin, api_key, updated FROM external_connectors')
      .all<ConnectorRow>()
    for (const row of res.results ?? []) {
      if (row && (row.instance === 'cn' || row.instance === 'global')) {
        map.set(row.instance, row)
      }
    }
  } catch (err) {
    // Allow isolated unit tests without migration 006 to fall back to env bindings.
    if (err instanceof Error && /no such table:\s*external_connectors|Unexpected SQL/i.test(err.message)) {
      return map
    }
    throw err
  }
  return map
}

export async function resolveExternalConnectors(env: Env): Promise<{
  connectors: Record<ExternalInstance, ExternalConnectorStatus>
  keys: Record<ExternalInstance, string | null>
  env: Env
}> {
  const defaults = resolveSites(env)
  const rows = await loadConnectorRows(env.DB)

  const connectors = {} as Record<ExternalInstance, ExternalConnectorStatus>
  const keys = {} as Record<ExternalInstance, string | null>

  for (const instance of EXTERNAL_INSTANCES) {
    const row = rows.get(instance)
    const defaultOrigin = defaults[instance]
    const rowOrigin = safeOriginFromRow(row?.origin)
    const origin = rowOrigin ?? defaultOrigin
    const envKey = envKeyFor(env, instance)

    let apiKey: string | null
    let source: 'db' | 'env' | 'none'
    if (row && row.api_key !== null && row.api_key !== undefined) {
      const trimmed = row.api_key.trim()
      apiKey = trimmed ? trimmed : null
      source = apiKey ? 'db' : 'none'
    } else if (envKey) {
      apiKey = envKey
      source = 'env'
    } else {
      apiKey = null
      source = 'none'
    }

    keys[instance] = apiKey
    connectors[instance] = {
      instance,
      origin,
      defaultOrigin,
      customOrigin: Boolean(rowOrigin),
      configured: Boolean(apiKey),
      source,
      keyPreview: previewKey(apiKey),
      hasEnvFallback: Boolean(envKey),
      updated: row ? Number(row.updated) || null : null,
    }
  }

  const effectiveEnv: Env = {
    ...env,
    DAMAIL_CN_ORIGIN: connectors.cn.origin,
    DAMAIL_GLOBAL_ORIGIN: connectors.global.origin,
    DAMAIL_CN_KEY: keys.cn ?? undefined,
    DAMAIL_GLOBAL_KEY: keys.global ?? undefined,
  }

  return { connectors, keys, env: effectiveEnv }
}

export async function getExternalConnectorStatuses(
  env: Env,
): Promise<Record<ExternalInstance, ExternalConnectorStatus>> {
  return (await resolveExternalConnectors(env)).connectors
}

async function fetchUpstream(
  origin: string,
  path: string,
  init: RequestInit,
): Promise<Response> {
  const url = new URL(path, origin)
  ensure(url.protocol === 'https:' && url.origin === origin, '无效的上游站点地址', 400)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url.toString(), {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Problem('连接 DaMail 超时，请检查站点可达性', 504)
    }
    throw new Problem('无法连接到 DaMail 站点，请检查地址与网络', 502)
  } finally {
    clearTimeout(timer)
  }
  if (String(res.type) === 'opaqueredirect' || res.redirected || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {})
    throw new Problem('DaMail 站点返回重定向，请填写最终 HTTPS 源地址', 502)
  }
  if (res.url) {
    let finalUrl: URL
    try {
      finalUrl = new URL(res.url)
    } catch {
      throw new Problem('DaMail 响应地址无效', 502)
    }
    ensure(finalUrl.protocol === 'https:' && finalUrl.origin === origin, 'DaMail 响应跳转到非法主机', 502)
  }
  return res
}

export async function verifyDaMailKey(
  origin: string,
  apiKey: string,
): Promise<{ accountCount: number }> {
  const res = await fetchUpstream(origin, '/api/v1/accounts', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  })
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => {})
    throw new Problem('DaMail 密钥认证失败或缺少读取权限，请检查密钥是否有效', 400)
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Problem(`DaMail 验证请求失败（HTTP ${res.status}）`, 502)
  }
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new Problem('DaMail 返回的数据格式无效，请确认站点地址正确', 502)
  }
  ensure(Array.isArray(data), 'DaMail 账户列表格式异常，请确认站点地址正确', 502)
  return { accountCount: data.length }
}

function extractSessionCookie(headers: Headers): string | null {
  const rawList: string[] =
    typeof (headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (headers as { getSetCookie: () => string[] }).getSetCookie()
      : []
  const fallback = headers.get('set-cookie')
  const candidates = rawList.length ? rawList : fallback ? [fallback] : []
  for (const header of candidates) {
    const match = /(?:^|,\s*)dm_session=([^;\s,]+)/.exec(header)
    if (match?.[1]) return match[1]
  }
  return null
}

async function upsertConnector(
  db: D1Database,
  instance: ExternalInstance,
  origin: string | null,
  apiKey: string | null,
) {
  const now = Date.now()
  await db
    .prepare(
      `INSERT INTO external_connectors (instance, origin, api_key, updated)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(instance) DO UPDATE SET
         origin = excluded.origin,
         api_key = excluded.api_key,
         updated = excluded.updated`,
    )
    .bind(instance, origin, apiKey, now)
    .run()
}

export const externalConfigSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('save'),
      instance: externalInstanceSchema,
      origin: z.string().trim().max(255).optional(),
      apiKey: z.string().trim().max(512).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('test'),
      instance: externalInstanceSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('clear'),
      instance: externalInstanceSchema,
      keepOrigin: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('reset'),
      instance: externalInstanceSchema,
    })
    .strict(),
])

export const externalConnectSchema = z
  .object({
    instance: externalInstanceSchema,
    origin: z.string().trim().max(255).optional(),
    username: z.string().trim().min(1, '请输入 DaMail 用户名').max(64),
    password: z.string().min(1, '请输入 DaMail 密码').max(200),
    keyName: z.string().trim().min(1).max(100).optional(),
  })
  .strict()

export async function handleExternalConfig(env: Env, body: Record<string, unknown>) {
  const parsed = externalConfigSchema.parse(body)
  const resolved = await resolveExternalConnectors(env)
  const current = resolved.connectors[parsed.instance]
  const currentKey = resolved.keys[parsed.instance]

  if (parsed.action === 'test') {
    ensure(currentKey, '该外部站点尚未配置密钥', 400)
    const verified = await verifyDaMailKey(current.origin, currentKey)
    return {
      connector: current,
      accountCount: verified.accountCount,
      message: `连接正常，当前可见 ${verified.accountCount} 个外部邮箱`,
    }
  }

  if (parsed.action === 'clear') {
    const keepOrigin = parsed.keepOrigin ? (current.customOrigin ? current.origin : null) : null
    await upsertConnector(env.DB, parsed.instance, keepOrigin, '')
    const updated = (await resolveExternalConnectors(env)).connectors[parsed.instance]
    return { connector: updated }
  }

  if (parsed.action === 'reset') {
    await env.DB.prepare('DELETE FROM external_connectors WHERE instance = ?')
      .bind(parsed.instance)
      .run()
    const updated = (await resolveExternalConnectors(env)).connectors[parsed.instance]
    return { connector: updated }
  }

  // action === 'save'
  const originProvided = parsed.origin !== undefined
  const normalizedOrigin = originProvided ? normalizeConnectorOrigin(parsed.origin) : null
  const originToStore = originProvided
    ? normalizedOrigin && normalizedOrigin !== current.defaultOrigin
      ? normalizedOrigin
      : null
    : current.customOrigin
      ? current.origin
      : null
  const targetOrigin = originToStore ?? current.defaultOrigin

  const rawKey = parsed.apiKey?.trim() ?? ''
  let keyToStore: string | null
  let keyToVerify: string | null

  if (rawKey) {
    ensure(DAMAIL_KEY_REGEX.test(rawKey), 'DaMail API Key 格式无效，应以 dm_ 开头且不少于 19 位', 400)
    keyToStore = rawKey
    keyToVerify = rawKey
  } else {
    ensure(currentKey, '请填写 DaMail API Key', 400)
    keyToStore = current.source === 'db' ? currentKey : null
    keyToVerify = currentKey
  }

  const verified = await verifyDaMailKey(targetOrigin, keyToVerify)
  await upsertConnector(env.DB, parsed.instance, originToStore, keyToStore)
  const updated = (await resolveExternalConnectors(env)).connectors[parsed.instance]
  return {
    connector: updated,
    accountCount: verified.accountCount,
  }
}

export async function connectDaMailWithLogin(env: Env, body: Record<string, unknown>) {
  const parsed = externalConnectSchema.parse(body)
  const resolved = await resolveExternalConnectors(env)
  const current = resolved.connectors[parsed.instance]

  const originProvided = parsed.origin !== undefined
  const normalizedOrigin = originProvided ? normalizeConnectorOrigin(parsed.origin) : null
  const originToStore = originProvided
    ? normalizedOrigin && normalizedOrigin !== current.defaultOrigin
      ? normalizedOrigin
      : null
    : current.customOrigin
      ? current.origin
      : null
  const targetOrigin = originToStore ?? current.defaultOrigin
  const keyName = parsed.keyName || `Mail Hub MCP (${parsed.instance})`

  // 1. Authenticate against DaMail to obtain a short-lived session cookie.
  // Never call /api/auth/logout afterwards because DaMail increments sessionEpoch globally on logout.
  const loginRes = await fetchUpstream(targetOrigin, '/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      username: parsed.username,
      password: parsed.password,
    }),
  })
  if (loginRes.status === 401) {
    await loginRes.body?.cancel().catch(() => {})
    throw new Problem('DaMail 用户名或密码错误', 401)
  }
  if (loginRes.status === 429) {
    await loginRes.body?.cancel().catch(() => {})
    throw new Problem('DaMail 登录尝试过于频繁，请稍后再试', 429)
  }
  if (!loginRes.ok) {
    await loginRes.body?.cancel().catch(() => {})
    throw new Problem(`DaMail 登录失败（HTTP ${loginRes.status}）`, 502)
  }
  await loginRes.body?.cancel().catch(() => {})

  const sessionToken = extractSessionCookie(loginRes.headers)
  ensure(sessionToken, '未能获取 DaMail 登录会话，请检查 DaMail 实例配置', 502)

  // 2. Issue a dedicated DaMail API key with all accounts (accountIds: null) and all scopes.
  const keyRes = await fetchUpstream(targetOrigin, '/api/admin/api-keys', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Cookie: `dm_session=${sessionToken}`,
      'x-damail': '1',
    },
    body: JSON.stringify({
      name: keyName,
      scopes: [...DAMAIL_ALL_SCOPES],
      accountIds: null,
    }),
  })
  if (!keyRes.ok) {
    await keyRes.body?.cancel().catch(() => {})
    throw new Problem(`在 DaMail 签发 API Key 失败（HTTP ${keyRes.status}）`, 502)
  }
  let created: unknown
  try {
    created = await keyRes.json()
  } catch {
    throw new Problem('DaMail 签发密钥返回格式无效', 502)
  }
  const issuedKey =
    created && typeof created === 'object' && typeof (created as { key?: unknown }).key === 'string'
      ? (created as { key: string }).key.trim()
      : ''
  const issuedName =
    created && typeof created === 'object' && typeof (created as { name?: unknown }).name === 'string'
      ? (created as { name: string }).name
      : keyName
  ensure(DAMAIL_KEY_REGEX.test(issuedKey), 'DaMail 返回的 API Key 格式异常', 502)

  // 3. Verify the newly issued key before saving it.
  const verified = await verifyDaMailKey(targetOrigin, issuedKey)
  await upsertConnector(env.DB, parsed.instance, originToStore, issuedKey)
  const updated = (await resolveExternalConnectors(env)).connectors[parsed.instance]

  return {
    connector: updated,
    accountCount: verified.accountCount,
    keyName: issuedName,
    scopes: [...DAMAIL_ALL_SCOPES],
    allAccounts: true,
  }
}
