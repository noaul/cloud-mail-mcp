export type Permission =
  | 'read'
  | 'create'
  | 'manage'
  | 'send'
  | 'attachment'
  | 'delete'

export type AccessMode = 'managed' | 'selected' | 'all'

export type DraftStatus =
  | 'draft'
  | 'pending'
  | 'sent'
  | 'rejected'
  | 'sending'
  | 'unknown'

export interface Settings {
  pattern: import('../../src/prefix').PrefixMode
  startsWith: string
  enabled: boolean
  allowDelete: boolean
  defaultDomain: string
  randomLength: number
  createLimit: number
  sendLimit: number
}

export interface Account {
  id: number
  email: string
  name: string
  unread: number
  primary: boolean
  source: string
  sourceName: string
  callers: {id:string,name:string}[]
  managed: boolean
  group: string
}

export interface Client {
  id: string
  name: string
  kind: string
  permissions: string[]
  mode: AccessMode
  accounts: number[]
  created: number
}

export interface DraftAttachment {
  name: string
}

export interface Draft {
  id: string
  accountId: number
  to: string[]
  subject: string
  text: string
  status: DraftStatus
  created: number
  attachments?: DraftAttachment[]
}

export interface LogEntry {
  tool: string
  client: string
  ok: boolean
  created: number
}

export interface Stats {
  calls: number
  created: number
  sent: number
}

export interface KeyPolicy {
  name: string
  permissions: string[]
  ai: boolean
  perMinute: number
  createLimit: number
}
export interface ApiKey extends KeyPolicy {
  id: string
  enabled: boolean
  created: number
  used: number
}
export interface AppState {
  keys: ApiKey[]
  settings: Settings
  domains: string[]
  accounts: Account[]
  clients: Client[]
  drafts: Draft[]
  logs: LogEntry[]
  stats: Stats
  endpoint: string
}

export type NavTab =
  | 'dashboard'
  | 'inboxes'
  | 'external'
  | 'clients'
  | 'api'
  | 'drafts'
  | 'logs'
  | 'settings'
  | 'guide'

export type ExternalPermission = 'read' | 'attachment' | 'manage' | 'draft'

export interface ExternalAccount {
  id: string
  email: string
  name: string
  unread: number
}

export interface ExternalGrant {
  clientId: string
  accounts: string[]
  permissions: string[]
}

export interface ExternalListResponse {
  ok?: boolean
  configured: boolean
  accounts: ExternalAccount[]
  grants: ExternalGrant[]
  errors: string[]
}

export interface ExternalPermissionMeta {
  key: ExternalPermission
  label: string
  desc: string
}

export const EXTERNAL_PERMISSION_LIST: ExternalPermissionMeta[] = [
  {
    key: 'read',
    label: '读取邮件',
    desc: '列出已授权外部账号的邮件、检索并读取正文'
  },
  {
    key: 'attachment',
    label: '附件访问',
    desc: '读取外部邮件附件或在草稿中附带附件'
  },
  {
    key: 'manage',
    label: '已读 / 星标',
    desc: '标记外部邮件已读、未读或加星标'
  },
  {
    key: 'draft',
    label: '草稿与提交审批',
    desc: '创建外部邮件草稿并提交发件审批（不可直接发送）'
  }
]

export const EXTERNAL_PERMISSION_MAP: Record<string, ExternalPermissionMeta> =
  Object.fromEntries(EXTERNAL_PERMISSION_LIST.map((item) => [item.key, item]))

export interface PermissionMeta {
  key: Permission
  label: string
  desc: string
  danger?: boolean
}

export const PERMISSION_LIST: PermissionMeta[] = [
  {
    key: 'read',
    label: '读取邮件',
    desc: '列出邮箱、检索与读取邮件正文'
  },
  {
    key: 'create',
    label: '创建邮箱',
    desc: '按策略新建托管邮箱地址'
  },
  {
    key: 'manage',
    label: '管理邮箱',
    desc: '重命名邮箱或调整所属分组'
  },
  {
    key: 'send',
    label: '直接发信',
    desc: '立即发出邮件，也可以保存和发送草稿'
  },
  {
    key: 'attachment',
    label: '附件访问',
    desc: '读取邮件附件或在草稿中附带附件'
  },
  {
    key: 'delete',
    label: '删除邮箱',
    desc: '高危权限：需全局开启且为当前客户端单独授权',
    danger: true
  }
]

export const PERMISSION_MAP: Record<string, PermissionMeta> = Object.fromEntries(
  PERMISSION_LIST.map((item) => [item.key, item])
)

export const ACCESS_MODE_META: Record<
  AccessMode,
  { label: string; short: string; desc: string }
> = {
  managed: {
    label: '托管邮箱与额外授权',
    short: '托管邮箱',
    desc: '默认可访问 MCP 创建的邮箱，也可额外勾选已有地址。'
  },
  selected: {
    label: '指定邮箱列表',
    short: '指定邮箱',
    desc: '可访问勾选的邮箱和该客户端新建的地址。'
  },
  all: {
    label: '全部邮箱（仅原 Cloud Mail）',
    short: '全部原 Cloud Mail',
    desc: '仅可访问原 Cloud Mail 账户下所有邮箱（包含主账号），不含第三方邮箱；第三方邮箱需在「第三方邮箱」页单独授权，请谨慎授予。'
  }
}

export const DRAFT_STATUS_META: Record<
  DraftStatus,
  { label: string; tone: 'neutral' | 'warning' | 'success' | 'danger' | 'info' }
> = {
  pending: { label: '历史草稿', tone: 'warning' },
  draft: { label: '草稿', tone: 'neutral' },
  sending: { label: '发送中', tone: 'info' },
  sent: { label: '已发送', tone: 'success' },
  rejected: { label: '已取消', tone: 'danger' },
  unknown: { label: '未知状态', tone: 'neutral' }
}
