import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod/v3'
import { type Client, ensure, type Env, Problem, type Store } from './store'

export const externalPermissions = ['read', 'attachment', 'manage', 'draft'] as const
export type ExternalPermission = (typeof externalPermissions)[number]

export interface ExternalAccount {
  id: string
  email: string
  name: string
  unread: number
}

export interface ExternalGrant {
  clientId: string
  accounts: string[]
  permissions: ExternalPermission[]
}

export interface ExternalAccountList {
  accounts: ExternalAccount[]
  errors: string[]
}

export interface ExternalListResult {
  configured: boolean
  accounts: ExternalAccount[]
  grants: ExternalGrant[]
  errors: string[]
}

export type ListExternalAccountsFn = (env: Env) => Promise<ExternalAccountList>
export type RegisterExternalToolsFn = (
  server: McpServer,
  env: Env,
  client: Client,
  grant: { accounts: string[]; permissions: string[] },
) => Promise<void> | void

const externalAccountIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^(cn|global):[1-9]\d*$/)

const externalPermissionSchema = z.enum(externalPermissions)

export const externalGrantSchema = z
  .object({
    clientId: z.string().uuid(),
    accounts: z.array(externalAccountIdSchema).max(500),
    permissions: z.array(externalPermissionSchema).max(16),
  })
  .strict()

type ExternalGrantRow = {
  client: string
  accounts: string
  permissions: string
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)]
}

function redactSecrets(text: string, env: Pick<Env, 'DAMAIL_CN_KEY' | 'DAMAIL_GLOBAL_KEY'>): string {
  let out = String(text).replace(/\bdm_[A-Za-z0-9\-._~+/=]+\b/g, '[redacted]')
  for (const secret of [env.DAMAIL_CN_KEY, env.DAMAIL_GLOBAL_KEY]) {
    const trimmed = secret?.trim()
    if (trimmed) out = out.replaceAll(trimmed, '[redacted]')
  }
  return out
}

function parseGrantRow(row: ExternalGrantRow | null | undefined): ExternalGrant | null {
  if (!row) return null
  try {
    const accounts = unique(z.array(externalAccountIdSchema).parse(JSON.parse(row.accounts)))
    const permissions = unique(z.array(externalPermissionSchema).parse(JSON.parse(row.permissions)))
    if (!accounts.length || !permissions.length) return null
    return { clientId: row.client, accounts, permissions }
  } catch {
    return null
  }
}

export function isExternalConfigured(env: Pick<Env, 'DAMAIL_CN_KEY' | 'DAMAIL_GLOBAL_KEY'>): boolean {
  return Boolean(env.DAMAIL_CN_KEY?.trim() || env.DAMAIL_GLOBAL_KEY?.trim())
}

export function isExternalAccountConfigured(
  env: Pick<Env, 'DAMAIL_CN_KEY' | 'DAMAIL_GLOBAL_KEY'>,
  accountId: string,
): boolean {
  if (accountId.startsWith('cn:')) return Boolean(env.DAMAIL_CN_KEY?.trim())
  if (accountId.startsWith('global:')) return Boolean(env.DAMAIL_GLOBAL_KEY?.trim())
  return false
}

export async function getExternalGrant(db: Store, clientId: string): Promise<ExternalGrant | null> {
  const row = await db
    .stmt(
      `SELECT g.client, g.accounts, g.permissions
       FROM external_grants g
       INNER JOIN clients c ON c.id = g.client
       WHERE g.client = ? AND c.kind IN ('token', 'oauth')`,
      clientId,
    )
    .first<ExternalGrantRow>()
  return parseGrantRow(row)
}

export async function listExternalGrants(db: Store): Promise<ExternalGrant[]> {
  const { results } = await db
    .stmt(
      `SELECT g.client, g.accounts, g.permissions
       FROM external_grants g
       INNER JOIN clients c ON c.id = g.client
       WHERE c.kind IN ('token', 'oauth')
       ORDER BY g.updated DESC, g.client ASC`,
    )
    .all<ExternalGrantRow>()
  const grants: ExternalGrant[] = []
  for (const row of results) {
    const parsed = parseGrantRow(row)
    if (parsed) grants.push(parsed)
  }
  return grants
}

function sanitizeAccounts(accounts: ExternalAccount[]): ExternalAccount[] {
  return accounts.map(({ id, email, name, unread }) => ({
    id: String(id),
    email: String(email),
    name: String(name ?? ''),
    unread: Number.isFinite(Number(unread)) ? Number(unread) : 0,
  }))
}

export async function externalList(
  db: Store,
  listAccounts: ListExternalAccountsFn,
): Promise<ExternalListResult> {
  const configured = isExternalConfigured(db.env)
  if (!configured) {
    return {
      configured: false,
      accounts: [],
      grants: await listExternalGrants(db),
      errors: [],
    }
  }
  const [grants, remote] = await Promise.all([
    listExternalGrants(db),
    listAccounts(db.env).catch((): ExternalAccountList => ({
      accounts: [],
      errors: ['外部邮箱服务暂时不可用'],
    })),
  ])
  return {
    configured: true,
    accounts: sanitizeAccounts(Array.isArray(remote?.accounts) ? remote.accounts : []),
    grants,
    errors: (Array.isArray(remote?.errors) ? remote.errors : []).map((err) =>
      redactSecrets(err, db.env),
    ),
  }
}

export async function externalGrant(
  db: Store,
  body: Record<string, unknown>,
  listAccounts: ListExternalAccountsFn,
): Promise<ExternalGrant> {
  const parsed = externalGrantSchema.parse(body)
  const clientId = parsed.clientId
  const accounts = unique(parsed.accounts)
  const permissions = unique(parsed.permissions)

  const knownClient = await db
    .stmt("SELECT id FROM clients WHERE id=? AND kind IN ('token','oauth')", clientId)
    .first<{ id: string }>()
  ensure(knownClient, 'MCP 客户端不存在', 404)

  if (!accounts.length || !permissions.length) {
    await db.stmt('DELETE FROM external_grants WHERE client=?', clientId).run()
    return { clientId, accounts: [], permissions: [] }
  }

  ensure(isExternalConfigured(db.env), '未配置外部邮箱服务', 400)
  let remote: ExternalAccountList
  try {
    remote = await listAccounts(db.env)
  } catch {
    throw new Problem('无法获取外部邮箱账号列表，请稍后重试', 502)
  }
  const validIds = new Set(
    (Array.isArray(remote?.accounts) ? remote.accounts : []).map((a) => String(a.id)),
  )
  for (const accountId of accounts) {
    ensure(validIds.has(accountId), '包含不存在或当前不可用的外部邮箱账号', 400)
  }

  await db
    .stmt(
      `INSERT INTO external_grants (client, accounts, permissions, updated)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(client) DO UPDATE SET
         accounts = excluded.accounts,
         permissions = excluded.permissions,
         updated = excluded.updated`,
      clientId,
      JSON.stringify(accounts),
      JSON.stringify(permissions),
      Date.now(),
    )
    .run()

  return { clientId, accounts, permissions }
}

export async function registerClientExternalTools(
  server: McpServer,
  db: Store,
  client: Client,
  registerTools: RegisterExternalToolsFn,
): Promise<boolean> {
  if (!isExternalConfigured(db.env)) return false
  if (client.kind !== 'token' && client.kind !== 'oauth') return false
  const grant = await getExternalGrant(db, client.id)
  if (!grant) return false
  const accounts = grant.accounts.filter((id) => isExternalAccountConfigured(db.env, id))
  if (!accounts.length || !grant.permissions.length) return false
  try {
    await registerTools(server, db.env, client, {
      accounts,
      permissions: grant.permissions,
    })
    return true
  } catch (e) {
    console.error('External tools registration failed', e instanceof Error ? e.name : 'internal')
    return false
  }
}
