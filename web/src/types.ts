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
  groups?: string[]
  prefixes?: string[]
  suffixes?: string[]
  created: number
}

export interface DraftAttachment {
  name: string
}

export type DraftInput = {
  text?:string
  html?:string
  template?:keyof typeof import('../../src/typography').templates
  fontFamily?:keyof typeof import('../../src/typography').fonts
  bodyFontSize?:number
  headingFontSize?:number
  heading?:string
  lineHeight?:number
  includeSignature?:boolean
}

export interface Draft {
  revision: number
  editor?: {input:DraftInput}
  id: string
  accountId: number
  to: string[]
  subject: string
  text: string
  html?: string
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
  portals?: {
    cn?: string
    global?: string
  }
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

export type ExternalInstance = 'cn' | 'global'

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

export interface ExternalConfigResponse {
  connectors: Record<ExternalInstance, ExternalConnectorStatus>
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
    desc: '列出邮件、搜索与读取正文'
  },
  {
    key: 'attachment',
    label: '附件访问',
    desc: '下载附件或在草稿中附带附件'
  },
  {
    key: 'manage',
    label: '已读 / 星标',
    desc: '标记已读、未读或星标'
  },
  {
    key: 'draft',
    label: '草稿与审批',
    desc: '保存草稿并提交网页发件审批'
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
    desc: '列出邮箱、搜索与读取正文'
  },
  {
    key: 'create',
    label: '创建邮箱',
    desc: '新建托管邮箱地址'
  },
  {
    key: 'manage',
    label: '管理邮箱',
    desc: '改名、分组、已读与星标'
  },
  {
    key: 'send',
    label: '直接发信',
    desc: '立即发信或管理发送草稿'
  },
  {
    key: 'attachment',
    label: '附件访问',
    desc: '下载附件或在草稿中附带附件'
  },
  {
    key: 'delete',
    label: '删除邮箱',
    desc: '需同时开启全局删除开关',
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
    label: '按筛选规则（含托管邮箱）',
    short: '规则·含托管',
    desc: '满足下方任一规则即可访问（已开启“包含所有托管邮箱”）'
  },
  selected: {
    label: '按筛选规则指定范围',
    short: '按筛选规则',
    desc: '仅满足下方勾选的分组、前缀、精确邮箱或该客户端新建的地址'
  },
  all: {
    label: '全部自建邮箱',
    short: '全部自建',
    desc: '包含主账号在内的所有自建邮箱（不含第三方邮箱）'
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
