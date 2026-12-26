import type {
  AccessMode,
  AppState,
  ExternalConfigResponse,
  ExternalConnectorStatus,
  ExternalInstance,
  ExternalListResponse,
  Settings
} from './types'

export class ApiError extends Error {
  status: number
  payload: unknown

  constructor(status: number, message: string, payload?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
  }
}

async function parseResponse(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

function extractErrorMessage(res: Response, data: unknown): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const msg = (data as { error?: unknown }).error
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim()
    }
  }
  if (res.status === 401) return '管理员会话已失效，请重新登录'
  if (res.status === 403) return '没有执行该操作的权限'
  if (res.status === 404) return '请求的接口或资源不存在'
  return `请求失败（HTTP ${res.status}）`
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.headers as Record<string, string> | undefined)
  }
  if (init.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }

  let res: Response
  try {
    res = await fetch(url, {
      credentials: 'same-origin',
      ...init,
      headers
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : '网络连接异常'
    throw new ApiError(0, `无法连接到服务端：${msg}`)
  }

  const data = await parseResponse(res)
  if (!res.ok) {
    throw new ApiError(res.status, extractErrorMessage(res, data), data)
  }

  return data as T
}

export function fetchState(): Promise<AppState> {
  return requestJson<AppState>('/api/state', {
    method: 'GET',
    cache: 'no-store'
  })
}

export function postLoginToken(token: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/login', {
    method: 'POST',
    body: JSON.stringify({ token })
  })
}

export function postLogout(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/logout', {
    method: 'POST',
    body: JSON.stringify({})
  })
}

export function postSettings(settings: Settings): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/settings', {
    method: 'POST',
    body: JSON.stringify(settings)
  })
}

export interface CreateClientPayload {
  name: string
  permissions: string[]
  mode: AccessMode
  accounts: number[]
  groups?: string[]
  prefixes?: string[]
  suffixes?: string[]
}

export interface CreateClientResult {
  ok?: boolean
  token: string
  id?: string
}

export function postCreateClient(
  payload: CreateClientPayload
): Promise<CreateClientResult> {
  return requestJson<CreateClientResult>('/api/clients', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export interface UpdateClientPayload {
  id: string
  permissions: string[]
  mode: AccessMode
  accounts: number[]
  groups?: string[]
  prefixes?: string[]
  suffixes?: string[]
}

export function postUpdateClient(
  payload: UpdateClientPayload
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/clients/update', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export function postRevokeClient(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/revoke', {
    method: 'POST',
    body: JSON.stringify({ id })
  })
}

export interface OAuthCleanupResponse {
  ok: boolean
  removedClients: number
  keptClients: number
}

export function postOAuthCleanup(): Promise<OAuthCleanupResponse> {
  return requestJson<OAuthCleanupResponse>('/api/oauth/cleanup', {
    method: 'POST',
    body: JSON.stringify({})
  })
}

export interface CreateInboxPayload {
  prefix?: string
  domain?: string
  name?: string
  group?: string
}

export function postCreateInbox(
  payload: CreateInboxPayload
): Promise<{ ok: boolean; email?: string }> {
  const clean: CreateInboxPayload = {}
  if (payload.prefix?.trim()) clean.prefix = payload.prefix.trim()
  if (payload.domain?.trim()) clean.domain = payload.domain.trim()
  if (payload.name?.trim()) clean.name = payload.name.trim()
  if (payload.group?.trim()) clean.group = payload.group.trim()

  return requestJson<{ ok: boolean; email?: string }>('/api/inboxes', {
    method: 'POST',
    body: JSON.stringify(clean)
  })
}

export interface BatchCreateInboxItem {
  prefix: string
  domain?: string
}

export interface BatchCreateInboxPayload {
  items: BatchCreateInboxItem[]
  name?: string
  group?: string
}

export interface BatchCreateInboxResult {
  ok: boolean
  created: { id: number; email: string; name: string; group: string }[]
  failed: { prefix: string; domain: string; error: string }[]
}

export function postBatchCreateInboxes(
  payload: BatchCreateInboxPayload
): Promise<BatchCreateInboxResult> {
  const body: BatchCreateInboxPayload = {
    items: payload.items.map((it) => ({
      prefix: it.prefix.trim(),
      ...(it.domain?.trim() ? { domain: it.domain.trim() } : {})
    }))
  }
  if (payload.name?.trim()) body.name = payload.name.trim()
  if (payload.group !== undefined) body.group = payload.group.trim()

  return requestJson<BatchCreateInboxResult>('/api/inboxes/batch', {
    method: 'POST',
    body: JSON.stringify(body)
  })
}

export interface ManageInboxPayload {
  action: 'rename' | 'group' | 'delete'
  accountId: number
  name?: string
  group?: string
  confirmEmail?: string
}

export function postManageInbox(
  payload: ManageInboxPayload
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/manage', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export type BatchManageInboxPayload =
  | { action: 'group'; accountIds: number[]; group: string }
  | { action: 'rename'; accountIds: number[]; name: string }
  | {
      action: 'delete'
      items: { accountId: number; confirmEmail: string }[]
    }

export interface BatchManageInboxResult {
  ok: boolean
  succeeded: number[]
  failed: { accountId: number; error: string }[]
}

export function postBatchManageInboxes(
  payload: BatchManageInboxPayload
): Promise<BatchManageInboxResult> {
  return requestJson<BatchManageInboxResult>('/api/manage/batch', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export interface DraftAction {
  revision: number
  id: string
  action: 'send' | 'cancel'
}

export function postDraftAction(
  payload: DraftAction
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/drafts', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export function postTestEndpoint(): Promise<Record<string, unknown>> {
  return requestJson<Record<string, unknown>>('/api/test', {
    method: 'POST',
    body: JSON.stringify({})
  })
}

export function postExternalList(): Promise<ExternalListResponse> {
  return requestJson<ExternalListResponse>('/api/externalList', {
    method: 'POST',
    body: JSON.stringify({})
  })
}

export interface ExternalGrantPayload {
  clientId: string
  accounts: string[]
  permissions: string[]
}

export function postExternalGrant(
  payload: ExternalGrantPayload
): Promise<{ ok?: boolean }> {
  return requestJson<{ ok?: boolean }>('/api/externalGrant', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export function fetchExternalConfig(): Promise<ExternalConfigResponse> {
  return requestJson<ExternalConfigResponse>('/api/externalConfig', {
    method: 'GET',
    cache: 'no-store'
  })
}

export type ExternalConfigPayload =
  | {
      action: 'save'
      instance: ExternalInstance
      origin?: string
      apiKey?: string
    }
  | {
      action: 'test'
      instance: ExternalInstance
    }
  | {
      action: 'clear'
      instance: ExternalInstance
      keepOrigin?: boolean
    }
  | {
      action: 'reset'
      instance: ExternalInstance
    }

export interface ExternalConfigActionResult {
  ok: boolean
  connector: ExternalConnectorStatus
  accountCount?: number
  message?: string
}

export function postExternalConfig(
  payload: ExternalConfigPayload
): Promise<ExternalConfigActionResult> {
  return requestJson<ExternalConfigActionResult>('/api/externalConfig', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

export interface ExternalConnectPayload {
  instance: ExternalInstance
  origin?: string
  username: string
  password: string
  keyName?: string
}

export interface ExternalConnectResult {
  ok: boolean
  connector: ExternalConnectorStatus
  accountCount: number
  keyName: string
  scopes: string[]
  allAccounts: boolean
}

export function postExternalConnect(
  payload: ExternalConnectPayload
): Promise<ExternalConnectResult> {
  return requestJson<ExternalConnectResult>('/api/externalConnect', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}
