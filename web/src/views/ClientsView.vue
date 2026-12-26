<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  Check,
  Copy,
  Globe,
  Inbox,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import {
  ACCESS_MODE_META,
  EXTERNAL_PERMISSION_LIST,
  PERMISSION_LIST,
  type AccessMode,
  type AppState,
  type Client,
  type ExternalAccount,
  type ExternalGrant,
  type ExternalListResponse,
  type ExternalPermission
} from '../types'
import {
  ApiError,
  postCreateClient,
  postExternalGrant,
  postExternalList,
  postOAuthCleanup,
  postRevokeClient,
  postUpdateClient
} from '../api'
import { copyToClipboard, formatDateTime } from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
  refreshTick?: number
}>()

const emit = defineEmits<{
  (e: 'refresh'): Promise<void>
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const VALID_EXTERNAL_PERMS = new Set<string>(
  EXTERNAL_PERMISSION_LIST.map((item) => item.key)
)

const sortedClients = computed(() =>
  [...props.state.clients].sort((a, b) => b.created - a.created)
)

// External accounts & per-client grants loaded on demand
const extLoading = ref(false)
const extLoaded = ref(false)
const extConfigured = ref(true)
const extAccounts = ref<ExternalAccount[]>([])
const extGrants = ref<ExternalGrant[]>([])
const extErrors = ref<string[]>([])
const extRequestError = ref('')
let extSeq = 0

function regionOfId(id: string): {
  key: string
  label: string
  badgeClass: string
} {
  const idx = id.indexOf(':')
  const prefix = idx > 0 ? id.slice(0, idx).toLowerCase() : ''
  if (prefix === 'cn') {
    return { key: 'cn', label: '国内', badgeClass: 'badge-info' }
  }
  if (prefix === 'global') {
    return { key: 'global', label: '国外', badgeClass: 'badge-accent' }
  }
  return {
    key: prefix || 'other',
    label: prefix ? prefix.toUpperCase() : '外部',
    badgeClass: ''
  }
}

function normalizeExternal(raw: ExternalListResponse) {
  extConfigured.value = Boolean(raw?.configured)
  extAccounts.value = Array.isArray(raw?.accounts)
    ? raw.accounts.map((acc) => ({
        id: String(acc.id ?? ''),
        email: String(acc.email ?? ''),
        name: String(acc.name ?? ''),
        unread: Number.isFinite(Number(acc.unread)) ? Number(acc.unread) : 0
      }))
    : []
  extGrants.value = Array.isArray(raw?.grants)
    ? raw.grants
        .filter((g) => g && typeof g.clientId === 'string' && g.clientId)
        .map((g) => ({
          clientId: g.clientId,
          accounts: Array.isArray(g.accounts)
            ? [...new Set(g.accounts.map(String).filter(Boolean))]
            : [],
          permissions: Array.isArray(g.permissions)
            ? [
                ...new Set(
                  g.permissions
                    .map(String)
                    .filter((p) => VALID_EXTERNAL_PERMS.has(p))
                )
              ]
            : []
        }))
    : []
  extErrors.value = Array.isArray(raw?.errors)
    ? raw.errors.map(String).filter(Boolean)
    : []
}

async function loadExternal(manual = false) {
  const seq = ++extSeq
  extLoading.value = true
  extRequestError.value = ''
  try {
    const res = await postExternalList()
    if (seq !== extSeq) return
    normalizeExternal(res)
    extLoaded.value = true
    if (manual) {
      if (extErrors.value.length > 0) {
        toast.warning('已刷新，部分第三方邮箱站点离线')
      } else {
        toast.success('第三方邮箱状态已刷新')
      }
    }
  } catch (err) {
    if (seq !== extSeq) return
    if (err instanceof ApiError && err.status === 401) {
      emit('unauthorized')
      return
    }
    const msg =
      err instanceof ApiError ? err.message : '无法连接第三方邮箱服务'
    extRequestError.value = msg
    if (manual) toast.error(msg)
  } finally {
    if (seq === extSeq) extLoading.value = false
  }
}

onMounted(() => {
  void loadExternal(false)
})

watch(
  () => props.refreshTick,
  () => {
    void loadExternal(false)
  }
)

onBeforeUnmount(() => {
  extSeq += 1
})

const extAccountMap = computed(() => {
  const map = new Map<string, ExternalAccount>()
  for (const acc of extAccounts.value) map.set(acc.id, acc)
  return map
})

const extGrantMap = computed(() => {
  const map = new Map<string, ExternalGrant>()
  for (const g of extGrants.value) map.set(g.clientId, g)
  return map
})

function hasActiveExtGrant(grant?: ExternalGrant | null): boolean {
  return Boolean(
    grant && grant.accounts.length > 0 && grant.permissions.length > 0
  )
}

function hasAnyExtGrant(grant?: ExternalGrant | null): boolean {
  return Boolean(
    grant && (grant.accounts.length > 0 || grant.permissions.length > 0)
  )
}

function applyLocalExtGrant(
  clientId: string,
  nextAccounts: string[],
  nextPermissions: string[]
) {
  const rest = extGrants.value.filter((g) => g.clientId !== clientId)
  if (nextAccounts.length > 0 || nextPermissions.length > 0) {
    rest.push({
      clientId,
      accounts: [...nextAccounts],
      permissions: [...nextPermissions]
    })
  }
  extGrants.value = rest
}

function handleError(err: unknown, fallback: string) {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      emit('unauthorized')
      return
    }
    toast.error(err.message)
    return
  }
  toast.error(fallback)
}

function accountEmailById(id: number): string {
  const found = props.state.accounts.find((a) => a.id === id)
  return found ? found.email : `#${id}`
}

function kindLabel(kind: string): string {
  const k = (kind || '').toLowerCase()
  if (k === 'oauth') return 'OAuth'
  if (k === 'token' || k === 'bearer') return '令牌'
  return kind || '客户端'
}

function formatShortDate(ts: number): string {
  return formatDateTime(ts).slice(0, 10)
}

interface ClientCloudSummary {
  scopeLabel: string
  scopeTitle: string
  scopeTone: 'warn' | 'accent'
  permText: string
  permTitle: string
  hasDelete: boolean
}

function summarizeCloud(client: Client): ClientCloudSummary | null {
  if (client.permissions.length === 0) return null
  const orderedPerms = PERMISSION_LIST.filter((p) =>
    client.permissions.includes(p.key)
  )
  const hasDelete = client.permissions.includes('delete')
  const regularLabels = orderedPerms
    .filter((p) => p.key !== 'delete')
    .map((p) => p.label)
  const allLabels = orderedPerms.map((p) => p.label)

  let permText = ''
  if (regularLabels.length === 5) {
    permText = '全部常规权限'
  } else if (regularLabels.length <= 3) {
    permText = regularLabels.join(' · ')
  } else {
    permText = `${regularLabels.slice(0, 2).join(' · ')} 等 ${regularLabels.length} 项`
  }

  if (client.mode === 'all') {
    return {
      scopeLabel: '自建 · 全部邮箱',
      scopeTitle: ACCESS_MODE_META.all.desc,
      scopeTone: 'warn',
      permText,
      permTitle: allLabels.join('、'),
      hasDelete
    }
  }

  const rules: string[] = []
  if (client.mode === 'managed') rules.push('托管邮箱')
  for (const g of client.groups ?? []) rules.push(g)
  for (const p of client.prefixes ?? []) rules.push(`${p}*`)
  for (const s of client.suffixes ?? []) rules.push(`@${s}`)
  if (client.accounts.length > 0) {
    rules.push(
      client.accounts.length === 1
        ? accountEmailById(client.accounts[0])
        : `指定 ${client.accounts.length} 个`
    )
  }

  let ruleShort = '仅新建'
  if (rules.length > 0 && rules.length <= 2) {
    ruleShort = rules.join('、')
  } else if (rules.length > 2) {
    ruleShort = `${rules.slice(0, 2).join('、')} 等 ${rules.length} 项`
  }

  return {
    scopeLabel: `自建 · ${ruleShort}`,
    scopeTitle:
      rules.length > 0
        ? `命中规则：${rules.join(' / ')}`
        : '仅该客户端自行创建的托管邮箱',
    scopeTone: 'accent',
    permText,
    permTitle: allLabels.join('、'),
    hasDelete
  }
}

interface ClientExtSummary {
  active: boolean
  scopeLabel: string
  scopeTitle: string
  hasOffline: boolean
  permText: string
  permTitle: string
}

function summarizeExt(clientId: string): ClientExtSummary | null {
  const grant = extGrantMap.value.get(clientId)
  if (!hasAnyExtGrant(grant) || !grant) return null
  if (!hasActiveExtGrant(grant)) {
    return {
      active: false,
      scopeLabel: '第三方 · 未生效',
      scopeTitle: '需同时配置外部邮箱账号与权限',
      hasOffline: false,
      permText: '',
      permTitle: ''
    }
  }
  const accLabels = grant.accounts.map(
    (id) => extAccountMap.value.get(id)?.email || id
  )
  const hasOffline =
    extLoaded.value && grant.accounts.some((id) => !extAccountMap.value.has(id))
  const scopeLabel =
    grant.accounts.length === 1
      ? `第三方 · ${accLabels[0]}`
      : `第三方 · ${grant.accounts.length} 个账号`

  const orderedPerms = EXTERNAL_PERMISSION_LIST.filter((p) =>
    grant.permissions.includes(p.key)
  ).map((p) => p.label)

  const permText =
    orderedPerms.length === EXTERNAL_PERMISSION_LIST.length
      ? '全部权限'
      : orderedPerms.length <= 3
        ? orderedPerms.join(' · ')
        : `${orderedPerms.slice(0, 2).join(' · ')} 等 ${orderedPerms.length} 项`

  return {
    active: true,
    scopeLabel,
    scopeTitle: accLabels.join('、'),
    hasOffline,
    permText,
    permTitle: orderedPerms.join('、')
  }
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((x) => set.has(x))
}

function sameNumberSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((x) => set.has(x))
}

// Unified Create / Edit Client Modal (Cloud Mail + External DaMail)
const PREFIX_RULE_RE = /^[a-z0-9_.-]+$/
const SUFFIX_RULE_RE = /^[a-z0-9_.-]+$/

function emailPrefix(email: string): string {
  const at = email.indexOf('@')
  return (at > 0 ? email.slice(0, at) : email).toLowerCase()
}

function emailSuffix(email: string): string {
  const at = email.indexOf('@')
  return (at > 0 ? email.slice(at + 1) : '').toLowerCase()
}

const formModal = reactive<{
  open: boolean
  tab: 'cloud' | 'external'
  editingId: string | null
  name: string
  kind: string
  permissions: string[]
  mode: AccessMode
  accounts: number[]
  groups: string[]
  prefixes: string[]
  suffixes: string[]
  customGroupInput: string
  customPrefixInput: string
  customSuffixInput: string
  prefixQuery: string
  extAccounts: string[]
  extInitialOfflineIds: string[]
  extPermissions: ExternalPermission[]
  extQuery: string
  extRegion: 'all' | 'cn' | 'global'
  submitting: boolean
}>({
  open: false,
  tab: 'cloud',
  editingId: null,
  name: '',
  kind: '',
  permissions: ['read'],
  mode: 'managed',
  accounts: [],
  groups: [],
  prefixes: [],
  suffixes: [],
  customGroupInput: '',
  customPrefixInput: '',
  customSuffixInput: '',
  prefixQuery: '',
  extAccounts: [],
  extInitialOfflineIds: [],
  extPermissions: [],
  extQuery: '',
  extRegion: 'all',
  submitting: false
})

function openCreateClient() {
  formModal.editingId = null
  formModal.tab = 'cloud'
  formModal.name = ''
  formModal.kind = ''
  formModal.permissions = ['read']
  formModal.mode = 'selected'
  formModal.accounts = []
  formModal.groups = []
  formModal.prefixes = []
  formModal.suffixes = []
  formModal.customGroupInput = ''
  formModal.customPrefixInput = ''
  formModal.customSuffixInput = ''
  formModal.prefixQuery = ''
  formModal.extAccounts = []
  formModal.extInitialOfflineIds = []
  formModal.extPermissions = []
  formModal.extQuery = ''
  formModal.extRegion = 'all'
  formModal.open = true
}

let extTouched = false
function openEditClient(client: Client, initialTab: 'cloud' | 'external' = 'cloud') {
  extTouched = false
  formModal.editingId = client.id
  formModal.tab = initialTab
  formModal.name = client.name
  formModal.kind = client.kind
  formModal.permissions = [...client.permissions]
  formModal.mode = client.mode
  formModal.accounts = [...client.accounts]
  formModal.groups = [...(client.groups ?? [])]
  formModal.prefixes = [...(client.prefixes ?? [])]
  formModal.suffixes = [...(client.suffixes ?? [])]
  formModal.customGroupInput = ''
  formModal.customPrefixInput = ''
  formModal.customSuffixInput = ''
  formModal.prefixQuery = ''
  syncExternalSelection(client.id)
  formModal.extQuery = ''
  formModal.extRegion = 'all'
  formModal.open = true
}

function syncExternalSelection(clientId: string) {
  const currentExt = extGrantMap.value.get(clientId)
  const existingMap = extAccountMap.value
  const currentExtAccounts = currentExt ? [...currentExt.accounts] : []
  formModal.extAccounts = currentExtAccounts
  formModal.extInitialOfflineIds = currentExtAccounts.filter(
    (id) => !existingMap.has(id)
  )
  formModal.extPermissions = currentExt
    ? currentExt.permissions.filter((p): p is ExternalPermission =>
        VALID_EXTERNAL_PERMS.has(p)
      )
    : []
}

watch(extGrants, () => {
  if (formModal.open && formModal.editingId && !extTouched) {
    syncExternalSelection(formModal.editingId)
  }
})

const nonPrimaryAccounts = computed(() =>
  props.state.accounts.filter((a) => !a.primary)
)

const availableGroups = computed(() => {
  const counts = new Map<string, number>()
  for (const acc of nonPrimaryAccounts.value) {
    if (acc.group) {
      counts.set(acc.group, (counts.get(acc.group) ?? 0) + 1)
    }
  }
  for (const selected of formModal.groups) {
    if (!counts.has(selected)) counts.set(selected, 0)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
})

const availablePrefixes = computed(() => {
  const set = new Set<string>(formModal.prefixes)
  for (const acc of nonPrimaryAccounts.value) {
    const p = emailPrefix(acc.email)
    if (p) set.add(p)
  }
  const q = formModal.prefixQuery.trim().toLowerCase()
  return [...set]
    .filter((p) => !q || p.includes(q))
    .map((prefix) => ({
      prefix,
      count: nonPrimaryAccounts.value.filter((a) =>
        emailPrefix(a.email).startsWith(prefix)
      ).length
    }))
    .sort((a, b) => {
      const aSel = formModal.prefixes.includes(a.prefix) ? 1 : 0
      const bSel = formModal.prefixes.includes(b.prefix) ? 1 : 0
      if (aSel !== bSel) return bSel - aSel
      return b.count - a.count || a.prefix.localeCompare(b.prefix)
    })
})

const availableSuffixes = computed(() => {
  const set = new Set<string>(formModal.suffixes)
  for (const acc of nonPrimaryAccounts.value) {
    const suffix = emailSuffix(acc.email)
    if (suffix) set.add(suffix)
  }
  return [...set].map((suffix) => ({
    suffix,
    count: nonPrimaryAccounts.value.filter((a) => emailSuffix(a.email) === suffix).length
  })).sort((a, b) => b.count - a.count || a.suffix.localeCompare(b.suffix))
})

function accountMatchedByRule(acc: {
  email: string
  primary: boolean
  group: string
}): boolean {
  if (acc.primary) return false
  if (acc.group && formModal.groups.includes(acc.group)) return true
  if (formModal.prefixes.length > 0) {
    const local = emailPrefix(acc.email)
    if (formModal.prefixes.some((p) => local.startsWith(p))) return true
  }
  if (formModal.suffixes.some((s) => emailSuffix(acc.email) === s)) return true
  return false
}

function selectRulesScope() {
  formModal.mode = 'selected'
}

const allStandardCloudSelected = computed(() =>
  PERMISSION_LIST.filter((p) => !p.danger).every((p) =>
    formModal.permissions.includes(p.key)
  )
)

function selectStandardPermissions() {
  const standard = PERMISSION_LIST.filter((p) => !p.danger).map((p) => p.key)
  const hasDelete = formModal.permissions.includes('delete')
  formModal.permissions = hasDelete ? [...standard, 'delete'] : standard
}

const allExtPermsSelected = computed(() =>
  EXTERNAL_PERMISSION_LIST.every((p) => formModal.extPermissions.includes(p.key))
)

function selectAllExtPermissions() {
  extTouched = true
  formModal.extPermissions = EXTERNAL_PERMISSION_LIST.map((p) => p.key)
}

const matchedCloudCount = computed(() => {
  if (formModal.permissions.length === 0) return 0
  if (formModal.mode === 'all') return props.state.accounts.length
  let count = 0
  for (const acc of props.state.accounts) {
    if (
      formModal.accounts.includes(acc.id) ||
      (formModal.mode === 'managed' && acc.managed) ||
      accountMatchedByRule(acc)
    ) {
      count++
    }
  }
  return count
})

const modalOfflineExtIds = computed(() => {
  const existing = extAccountMap.value
  const set = new Set<string>(
    formModal.extInitialOfflineIds.filter((id) => !existing.has(id))
  )
  for (const id of formModal.extAccounts) {
    if (!existing.has(id)) set.add(id)
  }
  return Array.from(set)
})

const filteredSelectableExtAccounts = computed(() => {
  const q = formModal.extQuery.trim().toLowerCase()
  return extAccounts.value.filter((acc) => {
    if (
      formModal.extRegion !== 'all' &&
      regionOfId(acc.id).key !== formModal.extRegion
    ) {
      return false
    }
    if (!q) return true
    return (
      acc.email.toLowerCase().includes(q) ||
      acc.name.toLowerCase().includes(q) ||
      acc.id.toLowerCase().includes(q)
    )
  })
})

function togglePermission(key: string) {
  const idx = formModal.permissions.indexOf(key)
  if (idx >= 0) formModal.permissions.splice(idx, 1)
  else formModal.permissions.push(key)
}

function toggleGroup(group: string) {
  const idx = formModal.groups.indexOf(group)
  if (idx >= 0) formModal.groups.splice(idx, 1)
  else formModal.groups.push(group)
}

function addCustomGroup() {
  const parts = formModal.customGroupInput
    .split(/[,，;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) return
  for (const g of parts) {
    if (g.length > 64 || /[\x00-\x1f\x7f]/.test(g)) {
      toast.warning(`分组名称「${g}」格式无效（最多 64 字符）`)
      return
    }
    if (!formModal.groups.includes(g)) formModal.groups.push(g)
  }
  formModal.customGroupInput = ''
}

function togglePrefix(prefix: string) {
  const idx = formModal.prefixes.indexOf(prefix)
  if (idx >= 0) formModal.prefixes.splice(idx, 1)
  else formModal.prefixes.push(prefix)
}

function addCustomPrefix() {
  const parts = formModal.customPrefixInput
    .split(/[\s,，;；]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (parts.length === 0) return
  for (const p of parts) {
    if (p.length > 64 || !PREFIX_RULE_RE.test(p)) {
      toast.warning(`前缀「${p}」仅支持字母、数字、下划线、点与连字符`)
      return
    }
    if (!formModal.prefixes.includes(p)) formModal.prefixes.push(p)
  }
  formModal.customPrefixInput = ''
}

function toggleSuffix(suffix: string) {
  const idx = formModal.suffixes.indexOf(suffix)
  if (idx >= 0) formModal.suffixes.splice(idx, 1)
  else formModal.suffixes.push(suffix)
}

function addCustomSuffix() {
  const parts = formModal.customSuffixInput.split(/[\s,，;；]+/).map((s) => s.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
  for (const suffix of parts) {
    if (suffix.length > 64 || !SUFFIX_RULE_RE.test(suffix)) {
      toast.warning(`后缀「${suffix}」格式无效`)
      return
    }
    if (!formModal.suffixes.includes(suffix)) formModal.suffixes.push(suffix)
  }
  formModal.customSuffixInput = ''
}

function clearSelectedAccounts() {
  formModal.accounts = []
}

function toggleExtAccount(id: string) {
  extTouched = true
  const idx = formModal.extAccounts.indexOf(id)
  if (idx >= 0) formModal.extAccounts.splice(idx, 1)
  else formModal.extAccounts.push(id)
}

function toggleExtPermission(key: ExternalPermission) {
  extTouched = true
  const idx = formModal.extPermissions.indexOf(key)
  if (idx >= 0) formModal.extPermissions.splice(idx, 1)
  else formModal.extPermissions.push(key)
}

function selectAllVisibleExtAccounts() {
  extTouched = true
  const set = new Set(formModal.extAccounts)
  for (const acc of filteredSelectableExtAccounts.value) {
    set.add(acc.id)
  }
  formModal.extAccounts = Array.from(set)
}

function clearExtSelection() {
  extTouched = true
  formModal.extAccounts = []
  formModal.extPermissions = []
}

const extHalfConfigured = computed(
  () =>
    (formModal.extAccounts.length > 0 && formModal.extPermissions.length === 0) ||
    (formModal.extAccounts.length === 0 && formModal.extPermissions.length > 0)
)

// One-time Token Reveal Modal
const tokenModal = reactive<{
  open: boolean
  clientName: string
  token: string
  copiedRaw: boolean
  copiedHeader: boolean
}>({
  open: false,
  clientName: '',
  token: '',
  copiedRaw: false,
  copiedHeader: false
})

async function copyToken(asHeader: boolean) {
  const value = asHeader ? `Bearer ${tokenModal.token}` : tokenModal.token
  const ok = await copyToClipboard(value)
  if (ok) {
    if (asHeader) {
      tokenModal.copiedHeader = true
      window.setTimeout(() => (tokenModal.copiedHeader = false), 1800)
    } else {
      tokenModal.copiedRaw = true
      window.setTimeout(() => (tokenModal.copiedRaw = false), 1800)
    }
    toast.success(asHeader ? '已复制 Authorization Bearer 值' : '已复制访问令牌')
  } else {
    toast.error('复制失败，请手动选中复制')
  }
}

function closeTokenModal() {
  tokenModal.open = false
  tokenModal.token = ''
  tokenModal.clientName = ''
}

async function submitClientForm() {
  if (!formModal.editingId && !formModal.name.trim()) {
    toast.warning('请输入客户端名称')
    return
  }
  if (extHalfConfigured.value) {
    formModal.tab = 'external'
    toast.warning('第三方邮箱请同时勾选账号与权限，或点击清空')
    return
  }
  if (formModal.permissions.length && formModal.mode !== 'all' &&
      (formModal.customGroupInput.trim() || formModal.customPrefixInput.trim() || formModal.customSuffixInput.trim())) {
    formModal.tab = 'cloud'
      toast.warning('还有未添加的分组、前缀或后缀。请先添加并核对范围，或清空输入框。')
    return
  }
  if (
    formModal.permissions.length > 0 &&
    formModal.mode === 'selected' &&
    formModal.accounts.length === 0 &&
    formModal.groups.length === 0 &&
    formModal.prefixes.length === 0 &&
    formModal.suffixes.length === 0
  ) {
    formModal.tab = 'cloud'
    toast.warning('请至少选择一项分组、前缀或后缀规则')
    return
  }
  if (
    formModal.permissions.length === 0 &&
    formModal.extAccounts.length === 0
  ) {
    toast.warning('请至少授予自建邮箱或第三方邮箱权限')
    return
  }

  const cleanExtAccounts = [...new Set(formModal.extAccounts)]
  const cleanExtPerms = [
    ...new Set(
      formModal.extPermissions.filter((p) => VALID_EXTERNAL_PERMS.has(p))
    )
  ]
  const effectiveMode: AccessMode =
    formModal.permissions.length === 0 ? 'selected' : formModal.mode
  const scopedCloud =
    effectiveMode !== 'all' && formModal.permissions.length > 0
  const accountsPayload = scopedCloud ? [...formModal.accounts] : []
  const groupsPayload = scopedCloud ? [...formModal.groups] : []
  const prefixesPayload = scopedCloud ? [...formModal.prefixes] : []
  const suffixesPayload = scopedCloud ? [...formModal.suffixes] : []

  formModal.submitting = true
  try {
    if (formModal.editingId) {
      const clientId = formModal.editingId
      const existingClient = props.state.clients.find((c) => c.id === clientId)
      const existingCloudAccounts =
        existingClient && existingClient.mode !== 'all'
          ? existingClient.accounts
          : []
      const existingCloudGroups =
        existingClient && existingClient.mode !== 'all'
          ? existingClient.groups ?? []
          : []
      const existingCloudPrefixes =
        existingClient && existingClient.mode !== 'all'
          ? existingClient.prefixes ?? []
          : []
      const existingCloudSuffixes =
        existingClient && existingClient.mode !== 'all'
          ? existingClient.suffixes ?? []
          : []
      const cloudChanged =
        !existingClient ||
        existingClient.mode !== effectiveMode ||
        !sameStringSet(existingClient.permissions, formModal.permissions) ||
        !sameNumberSet(existingCloudAccounts, accountsPayload) ||
        !sameStringSet(existingCloudGroups, groupsPayload) ||
        !sameStringSet(existingCloudPrefixes, prefixesPayload) ||
        !sameStringSet(existingCloudSuffixes, suffixesPayload)

      const existingExt = extGrantMap.value.get(clientId)
      const prevExtAcc = existingExt ? existingExt.accounts : []
      const prevExtPerm = existingExt ? existingExt.permissions : []
      const extChanged = extTouched && (
        !sameStringSet(prevExtAcc, cleanExtAccounts) ||
        !sameStringSet(prevExtPerm, cleanExtPerms))

      if (cloudChanged) {
        await postUpdateClient({
          id: clientId,
          permissions: [...formModal.permissions],
          mode: effectiveMode,
          accounts: accountsPayload,
          groups: groupsPayload,
          prefixes: prefixesPayload,
          suffixes: suffixesPayload
        })
      }
      if (extChanged) {
        await postExternalGrant({
          clientId,
          accounts: cleanExtAccounts,
          permissions: cleanExtPerms
        })
        applyLocalExtGrant(clientId, cleanExtAccounts, cleanExtPerms)
      }

      formModal.open = false
      toast.success('客户端授权已保存')
      if (cloudChanged) await emit('refresh')
      if (extChanged) void loadExternal(false)
    } else {
      const createdName = formModal.name.trim()
      const res = await postCreateClient({
        name: createdName,
        permissions: [...formModal.permissions],
        mode: effectiveMode,
        accounts: accountsPayload,
        groups: groupsPayload,
        prefixes: prefixesPayload,
        suffixes: suffixesPayload
      })
      formModal.open = false

      if (res.token) {
        tokenModal.clientName = createdName
        tokenModal.token = res.token
        tokenModal.copiedRaw = false
        tokenModal.copiedHeader = false
        tokenModal.open = true
      }

      if (cleanExtAccounts.length > 0 && cleanExtPerms.length > 0 && res.id) {
        try {
          await postExternalGrant({
            clientId: res.id,
            accounts: cleanExtAccounts,
            permissions: cleanExtPerms
          })
          applyLocalExtGrant(res.id, cleanExtAccounts, cleanExtPerms)
          void loadExternal(false)
        } catch (extErr) {
          const msg =
            extErr instanceof ApiError
              ? extErr.message
              : '第三方邮箱授权保存失败，请稍后编辑重试'
          toast.warning(`令牌已创建，但${msg}`)
        }
      }

      toast.success(`已创建客户端「${createdName}」`)
      await emit('refresh')
    }
  } catch (err) {
    handleError(err, formModal.editingId ? '保存客户端授权失败' : '创建客户端失败')
  } finally {
    formModal.submitting = false
  }
}

// Revoke Modal
const revokeModal = reactive<{
  open: boolean
  client: Client | null
  submitting: boolean
}>({
  open: false,
  client: null,
  submitting: false
})

function openRevokeModal(client: Client) {
  revokeModal.client = client
  revokeModal.open = true
}

async function confirmRevoke() {
  if (!revokeModal.client) return
  revokeModal.submitting = true
  try {
    const id = revokeModal.client.id
    const name = revokeModal.client.name
    await postRevokeClient(id)
    applyLocalExtGrant(id, [], [])
    revokeModal.open = false
    toast.success(`已吊销客户端「${name}」`)
    await emit('refresh')
  } catch (err) {
    handleError(err, '吊销客户端失败')
  } finally {
    revokeModal.submitting = false
  }
}
const cleaningOAuth = ref(false)

async function handleCleanupOAuth() {
  cleaningOAuth.value = true
  try {
    const res = await postOAuthCleanup()
    if (res.removedClients > 0) {
      toast.success(`已清理 ${res.removedClients} 条未授权的 OAuth 临时注册记录（保留 ${res.keptClients} 条已授权）`)
    } else {
      toast.info(`没有可清理的未授权 OAuth 临时注册（当前保留 ${res.keptClients} 条已授权）`)
    }
  } catch (err) {
    handleError(err, '清理临时注册失败')
  } finally {
    cleaningOAuth.value = false
  }
}

</script>

<template>
  <div class="clients-view">
    <div class="toolbar">
      <div class="callout-inline">
        <span
          class="badge"
          :class="state.settings.allowDelete ? 'badge-danger' : 'badge-info'"
        >
          <ShieldAlert v-if="state.settings.allowDelete" :size="12" />
          <ShieldCheck v-else :size="12" />
          {{
            state.settings.allowDelete
              ? '全局删除：已开启'
              : '全局删除：已关闭'
          }}
        </span>

        <span
          v-if="extRequestError || extErrors.length > 0"
          class="badge badge-warning"
        >
          <WifiOff :size="12" />
          <span>第三方站点部分离线</span>
        </span>
        <span v-else-if="extLoaded && extConfigured" class="badge">
          <Globe :size="12" />
          <span>外部邮箱 {{ extAccounts.length }} 个</span>
        </span>

        <button
          v-if="extRequestError || extErrors.length > 0"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="extLoading"
          @click="loadExternal(true)"
        >
          <RefreshCw :size="12" :class="{ spin: extLoading }" />
          <span>重试同步</span>
        </button>
      </div>

      <div class="toolbar-actions">
        <button
          type="button"
          class="btn"
          :disabled="cleaningOAuth"
          title="清理未经过你同意授权的 OAuth 动态注册临时客户端（不影响已授权客户端）"
          @click="handleCleanupOAuth"
        >
          <Loader2 v-if="cleaningOAuth" :size="14" class="spin" />
          <Trash2 v-else :size="14" />
          <span>{{ cleaningOAuth ? '清理中...' : '清理临时注册' }}</span>
        </button>

        <button type="button" class="btn btn-primary" @click="openCreateClient">
          <Plus :size="15" />
          <span>新建客户端令牌</span>
        </button>
      </div>
    </div>

    <div class="card">
      <div v-if="sortedClients.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <KeyRound :size="18" />
        </div>
        <div class="empty-state-title">暂无已授权客户端</div>
        <div class="empty-state-desc">
          支持新建 Bearer 访问令牌或通过 OAuth 授权连接，统一管理自建与第三方邮箱权限。
        </div>
      </div>

      <div v-else class="client-list">
        <div
          v-for="client in sortedClients"
          :key="client.id"
          class="client-row"
        >
          <div class="client-main">
            <div class="client-head">
              <span class="client-name">{{ client.name }}</span>
              <span class="client-kind">{{ kindLabel(client.kind) }}</span>
              <span
                class="client-date num"
                :title="`创建于 ${formatDateTime(client.created)} · ID: ${client.id}`"
              >
                {{ formatShortDate(client.created) }}
              </span>
            </div>

            <div class="client-scopes">
              <template v-for="cloud in [summarizeCloud(client)]" :key="'cloud'">
                <div v-if="cloud" class="scope-group">
                  <span
                    class="scope-pill"
                    :class="`scope-pill-${cloud.scopeTone}`"
                    :title="cloud.scopeTitle"
                  >
                    {{ cloud.scopeLabel }}
                  </span>
                  <span
                    v-if="cloud.permText"
                    class="scope-perms"
                    :title="cloud.permTitle"
                  >
                    {{ cloud.permText }}
                  </span>
                  <span
                    v-if="cloud.hasDelete"
                    class="badge"
                    :class="
                      state.settings.allowDelete
                        ? 'badge-danger'
                        : 'badge-warning'
                    "
                    :title="
                      state.settings.allowDelete
                        ? '已授予删除邮箱权限'
                        : '已勾选删除权限（当前全局删除关闭）'
                    "
                  >
                    删除邮箱
                  </span>
                </div>
              </template>

              <template v-for="ext in [summarizeExt(client.id)]" :key="'ext'">
                <div v-if="ext" class="scope-group">
                  <span
                    class="scope-pill"
                    :class="ext.active ? 'scope-pill-info' : 'scope-pill-warn'"
                    :title="ext.scopeTitle"
                  >
                    {{ ext.scopeLabel }}
                  </span>
                  <span
                    v-if="ext.hasOffline"
                    class="badge badge-warning"
                    title="包含当前离线的外部邮箱账号"
                  >
                    含离线
                  </span>
                  <span
                    v-if="ext.permText"
                    class="scope-perms"
                    :title="ext.permTitle"
                  >
                    {{ ext.permText }}
                  </span>
                </div>
              </template>

              <span
                v-if="
                  client.permissions.length === 0 &&
                  !hasAnyExtGrant(extGrantMap.get(client.id))
                "
                class="scope-empty"
              >
                暂无生效权限
              </span>
            </div>
          </div>

          <div class="client-actions">
            <button
              type="button"
              class="btn btn-sm"
              @click="openEditClient(client, 'cloud')"
            >
              <Pencil :size="13" />
              <span>编辑权限</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              @click="openEditClient(client, 'external')"
            >
              <Globe :size="13" />
              <span>第三方授权</span>
            </button>
            <button
              type="button"
              class="btn btn-danger-ghost btn-sm"
              @click="openRevokeModal(client)"
            >
              <Trash2 :size="13" />
              <span>吊销</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Unified Create / Edit Client Modal -->
    <BaseModal
      :open="formModal.open"
      :title="formModal.editingId ? '客户端授权设置' : '新建客户端令牌'"
      :subtitle="
        formModal.editingId
          ? `${formModal.name} · ${kindLabel(formModal.kind)}`
          : '令牌仅生成后显示一次'
      "
      width="lg"
      :closable="!formModal.submitting"
      @close="formModal.open = false"
    >
      <form
        id="client-auth-form"
        class="modal-form"
        @submit.prevent="submitClientForm"
      >
        <div v-if="!formModal.editingId" class="field">
          <label class="field-label" for="client-name-input">客户端名称</label>
          <input
            id="client-name-input"
            v-model="formModal.name"
            type="text"
            class="input input-compact-h"
            required
            placeholder="例如：Claude、Codex、Muse"
          />
        </div>

        <div class="segmented scope-tabs" role="tablist" aria-label="授权范围类型">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: formModal.tab === 'cloud' }"
            @click="formModal.tab = 'cloud'"
          >
            <Inbox :size="14" />
            <span>自建邮箱</span>
            <span class="segmented-count">
              {{
                formModal.permissions.length > 0
                  ? `${formModal.permissions.length} 项`
                  : '未启用'
              }}
            </span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: formModal.tab === 'external' }"
            @click="formModal.tab = 'external'"
          >
            <Globe :size="14" />
            <span>第三方邮箱</span>
            <span class="segmented-count">
              {{
                formModal.extAccounts.length > 0
                  ? `${formModal.extAccounts.length} 个`
                  : '未启用'
              }}
            </span>
          </button>
        </div>

        <!-- TAB 1: Cloud Mail -->
        <template v-if="formModal.tab === 'cloud'">
          <div class="field">
            <div class="selected-head">
              <label class="field-label">功能权限</label>
              <div class="picker-tools">
                <button
                  v-if="!allStandardCloudSelected"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="selectStandardPermissions"
                >
                  全选常规
                </button>
                <button
                  v-if="formModal.permissions.length > 0"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="formModal.permissions = []"
                >
                  清空
                </button>
              </div>
            </div>
            <div class="perm-chip-grid perm-chip-grid-3">
              <label
                v-for="item in PERMISSION_LIST"
                :key="item.key"
                class="perm-chip"
                :class="{
                  checked: formModal.permissions.includes(item.key),
                  danger: item.danger
                }"
              >
                <input
                  type="checkbox"
                  :checked="formModal.permissions.includes(item.key)"
                  @change="togglePermission(item.key)"
                />
                <span>{{ item.label }}</span>
              </label>
            </div>

            <div
              v-if="
                formModal.permissions.includes('delete') &&
                !state.settings.allowDelete
              "
              class="callout callout-warning callout-compact"
            >
              <AlertTriangle :size="14" class="callout-icon" />
              <div>需在「系统设置」开启全局删除后，删除邮箱权限才会生效。</div>
            </div>
          </div>

          <div v-if="formModal.permissions.length > 0" class="field">
            <div class="selected-head">
              <label class="field-label">授权范围</label>
              <span v-if="state.accounts.length > 0" class="scope-summary num">
                命中 {{ matchedCloudCount }} / {{ state.accounts.length }}
              </span>
            </div>
            <div class="mode-grid">
              <label
                class="mode-pill"
                :class="{ checked: formModal.mode !== 'all' }"
              >
                <input
                  type="radio"
                  name="client-access-mode"
                  value="selected"
                  :checked="formModal.mode !== 'all'"
                  @change="selectRulesScope"
                />
                <span>仅指定范围</span>
              </label>

              <label
                class="mode-pill"
                :class="{ checked: formModal.mode === 'all' }"
              >
                <input
                  type="radio"
                  name="client-access-mode"
                  value="all"
                  :checked="formModal.mode === 'all'"
                  @change="formModal.mode = 'all'"
                />
                <span>全部自建邮箱</span>
              </label>
            </div>
          </div>

          <div
            v-if="formModal.permissions.length > 0 && formModal.mode !== 'all'"
            class="rules-builder"
          >
            <div
              v-if="formModal.mode === 'managed' || formModal.accounts.length > 0"
              class="legacy-rule-bar"
            >
              <span
                v-if="formModal.mode === 'managed'"
                class="badge badge-success"
              >
                含全部托管邮箱
                <button
                  type="button"
                  class="chip-clear"
                  aria-label="移除托管邮箱规则"
                  @click="formModal.mode = 'selected'"
                >
                  ×
                </button>
              </span>
              <span
                v-if="formModal.accounts.length > 0"
                class="badge"
              >
                已指定 {{ formModal.accounts.length }} 个单个邮箱
                <button
                  type="button"
                  class="chip-clear"
                  aria-label="移除指定单个邮箱"
                  @click="clearSelectedAccounts"
                >
                  ×
                </button>
              </span>
            </div>

            <!-- Column 1: Group -->
            <div class="rule-col">
              <div class="rule-col-head">
                <span class="rule-col-title">
                  分组
                  <small v-if="formModal.groups.length > 0" class="num">
                    ({{ formModal.groups.length }})
                  </small>
                </span>
                <button
                  v-if="formModal.groups.length > 0"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="formModal.groups = []"
                >
                  清空
                </button>
              </div>

              <div v-if="availableGroups.length > 0" class="rule-chips">
                <label
                  v-for="item in availableGroups"
                  :key="item.name"
                  class="rule-chip"
                  :class="{ checked: formModal.groups.includes(item.name) }"
                >
                  <input
                    type="checkbox"
                    :checked="formModal.groups.includes(item.name)"
                    @change="toggleGroup(item.name)"
                  />
                  <span>{{ item.name }}</span>
                  <span class="chip-count num">{{ item.count }}</span>
                </label>
              </div>
              <div v-else class="rule-empty">暂无分组</div>

              <div class="rule-add-row">
                <input
                  v-model="formModal.customGroupInput"
                  type="text"
                  class="input input-compact rule-add-input"
                  placeholder="自定义分组"
                  @keydown.enter.prevent="addCustomGroup"
                />
                <button
                  type="button"
                  class="btn btn-xs"
                  aria-label="添加分组"
                  :disabled="!formModal.customGroupInput.trim()"
                  @click="addCustomGroup"
                >
                  添加
                </button>
              </div>
            </div>

            <!-- Column 2: Prefix -->
            <div class="rule-col">
              <div class="rule-col-head">
                <span class="rule-col-title">
                  前缀
                  <small v-if="formModal.prefixes.length > 0" class="num">
                    ({{ formModal.prefixes.length }})
                  </small>
                </span>
                <button
                  v-if="formModal.prefixes.length > 0"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="formModal.prefixes = []"
                >
                  清空
                </button>
              </div>

              <input
                v-if="availablePrefixes.length > 10 || formModal.prefixQuery"
                v-model="formModal.prefixQuery"
                type="search"
                class="input input-compact rule-filter-input"
                placeholder="筛选前缀..."
              />

              <div v-if="availablePrefixes.length > 0" class="rule-chips">
                <label
                  v-for="item in availablePrefixes"
                  :key="item.prefix"
                  class="rule-chip mono"
                  :class="{ checked: formModal.prefixes.includes(item.prefix) }"
                >
                  <input
                    type="checkbox"
                    :checked="formModal.prefixes.includes(item.prefix)"
                    @change="togglePrefix(item.prefix)"
                  />
                  <span>{{ item.prefix }}*</span>
                  <span class="chip-count num">{{ item.count }}</span>
                </label>
              </div>
              <div v-else class="rule-empty">
                {{ formModal.prefixQuery ? '无匹配项' : '暂无前缀' }}
              </div>

              <div class="rule-add-row">
                <input
                  v-model="formModal.customPrefixInput"
                  type="text"
                  class="input input-compact rule-add-input mono"
                  placeholder="自定义前缀"
                  @keydown.enter.prevent="addCustomPrefix"
                />
                <button
                  type="button"
                  class="btn btn-xs"
                  aria-label="添加前缀"
                  :disabled="!formModal.customPrefixInput.trim()"
                  @click="addCustomPrefix"
                >
                  添加
                </button>
              </div>
            </div>

            <!-- Column 3: Suffix -->
            <div class="rule-col">
              <div class="rule-col-head">
                <span class="rule-col-title">
                  后缀
                  <small v-if="formModal.suffixes.length > 0" class="num">
                    ({{ formModal.suffixes.length }})
                  </small>
                </span>
                <button
                  v-if="formModal.suffixes.length > 0"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="formModal.suffixes = []"
                >
                  清空
                </button>
              </div>

              <div v-if="availableSuffixes.length > 0" class="rule-chips">
                <label
                  v-for="item in availableSuffixes"
                  :key="item.suffix"
                  class="rule-chip mono"
                  :class="{ checked: formModal.suffixes.includes(item.suffix) }"
                >
                  <input
                    type="checkbox"
                    :checked="formModal.suffixes.includes(item.suffix)"
                    @change="toggleSuffix(item.suffix)"
                  />
                  <span>@{{ item.suffix }}</span>
                  <span class="chip-count num">{{ item.count }}</span>
                </label>
              </div>
              <div v-else class="rule-empty">暂无后缀</div>

              <div class="rule-add-row">
                <input
                  v-model="formModal.customSuffixInput"
                  type="text"
                  class="input input-compact rule-add-input mono"
                  placeholder="自定义后缀"
                  @keydown.enter.prevent="addCustomSuffix"
                />
                <button
                  type="button"
                  class="btn btn-xs"
                  aria-label="添加后缀"
                  :disabled="!formModal.customSuffixInput.trim()"
                  @click="addCustomSuffix"
                >
                  添加
                </button>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 2: External DaMail -->
        <template v-else>
          <div class="field">
            <div class="selected-head">
              <label class="field-label">功能权限</label>
              <div class="picker-tools">
                <button
                  v-if="!allExtPermsSelected"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="selectAllExtPermissions"
                >
                  全选
                </button>
                <button
                  v-if="
                    formModal.extAccounts.length > 0 ||
                    formModal.extPermissions.length > 0
                  "
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="clearExtSelection"
                >
                  清空
                </button>
              </div>
            </div>
            <div class="perm-chip-grid perm-chip-grid-4">
              <label
                v-for="item in EXTERNAL_PERMISSION_LIST"
                :key="item.key"
                class="perm-chip"
                :class="{ checked: formModal.extPermissions.includes(item.key) }"
              >
                <input
                  type="checkbox"
                  :checked="formModal.extPermissions.includes(item.key)"
                  @change="toggleExtPermission(item.key)"
                />
                <span>{{ item.label }}</span>
              </label>
            </div>
          </div>

          <div class="field">
            <div class="selected-head">
              <label class="field-label">
                外部邮箱
                <span v-if="formModal.extAccounts.length > 0" class="scope-summary num">
                  （已选 {{ formModal.extAccounts.length }}）
                </span>
              </label>
              <div class="picker-tools">
                <button
                  v-if="filteredSelectableExtAccounts.length > 0"
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="selectAllVisibleExtAccounts"
                >
                  全选当前
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  :disabled="extLoading"
                  @click="loadExternal(true)"
                >
                  <RefreshCw :size="12" :class="{ spin: extLoading }" />
                  <span>刷新</span>
                </button>
              </div>
            </div>

            <div v-if="extAccounts.length > 0" class="modal-filter-row">
              <input
                v-model="formModal.extQuery"
                type="search"
                class="input input-compact modal-search"
                placeholder="搜索外部邮箱..."
              />
              <div class="segmented">
                <button
                  type="button"
                  class="segmented-btn"
                  :class="{ active: formModal.extRegion === 'all' }"
                  @click="formModal.extRegion = 'all'"
                >
                  全部
                </button>
                <button
                  type="button"
                  class="segmented-btn"
                  :class="{ active: formModal.extRegion === 'cn' }"
                  @click="formModal.extRegion = 'cn'"
                >
                  国内
                </button>
                <button
                  type="button"
                  class="segmented-btn"
                  :class="{ active: formModal.extRegion === 'global' }"
                  @click="formModal.extRegion = 'global'"
                >
                  国外
                </button>
              </div>
            </div>

            <div
              v-if="extLoading && !extLoaded"
              class="callout callout-compact"
            >
              <Loader2 :size="14" class="spin callout-icon" />
              <span>正在加载第三方邮箱列表...</span>
            </div>

            <div
              v-else-if="
                extAccounts.length === 0 && modalOfflineExtIds.length === 0
              "
              class="callout callout-compact"
            >
              {{
                extErrors.length > 0 || extRequestError
                  ? '外部邮箱站点暂不可达。'
                  : '暂无外部邮箱账号。'
              }}
            </div>

            <div v-else class="account-picker">
              <label
                v-for="offId in modalOfflineExtIds"
                :key="offId"
                class="account-check-row"
              >
                <input
                  type="checkbox"
                  :checked="formModal.extAccounts.includes(offId)"
                  @change="toggleExtAccount(offId)"
                />
                <span class="badge" :class="regionOfId(offId).badgeClass">
                  {{ regionOfId(offId).label }}
                </span>
                <span class="mono truncate">{{ offId }}</span>
                <span class="badge badge-warning">离线</span>
              </label>

              <label
                v-for="acc in filteredSelectableExtAccounts"
                :key="acc.id"
                class="account-check-row"
              >
                <input
                  type="checkbox"
                  :checked="formModal.extAccounts.includes(acc.id)"
                  @change="toggleExtAccount(acc.id)"
                />
                <span class="badge" :class="regionOfId(acc.id).badgeClass">
                  {{ regionOfId(acc.id).label }}
                </span>
                <span class="mono truncate ext-email">{{ acc.email }}</span>
                <span v-if="acc.name" class="muted-small truncate">
                  {{ acc.name }}
                </span>
                <span v-if="acc.unread > 0" class="badge badge-info num">
                  {{ acc.unread }}
                </span>
              </label>
            </div>
          </div>
        </template>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="formModal.submitting"
          @click="formModal.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="client-auth-form"
          class="btn btn-primary"
          :disabled="formModal.submitting"
        >
          <Loader2 v-if="formModal.submitting" :size="14" class="spin" />
          <span>
            {{
              formModal.submitting
                ? '提交中...'
                : formModal.editingId
                  ? '保存授权'
                  : '生成令牌'
            }}
          </span>
        </button>
      </template>
    </BaseModal>

    <!-- One-Time Token Reveal Modal -->
    <BaseModal
      :open="tokenModal.open"
      title="客户端令牌已生成"
      :subtitle="`客户端：${tokenModal.clientName}`"
      width="md"
      :closable="false"
    >
      <div class="callout callout-warning">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          <strong>此访问令牌仅显示一次</strong>，请立即复制并妥善保存。
        </div>
      </div>

      <div class="field">
        <label class="field-label">Bearer Token</label>
        <div class="token-box mono">{{ tokenModal.token }}</div>
      </div>

      <div class="token-copy-actions">
        <button
          type="button"
          class="btn btn-primary"
          @click="copyToken(false)"
        >
          <Check v-if="tokenModal.copiedRaw" :size="14" />
          <Copy v-else :size="14" />
          <span>{{ tokenModal.copiedRaw ? '已复制令牌' : '复制纯令牌' }}</span>
        </button>
        <button
          type="button"
          class="btn"
          @click="copyToken(true)"
        >
          <Check v-if="tokenModal.copiedHeader" :size="14" />
          <Copy v-else :size="14" />
          <span>
            {{
              tokenModal.copiedHeader
                ? '已复制 Bearer 头值'
                : '复制 Bearer <token>'
            }}
          </span>
        </button>
      </div>

      <template #footer>
        <button
          type="button"
          class="btn btn-primary"
          @click="closeTokenModal"
        >
          我已保存令牌并关闭
        </button>
      </template>
    </BaseModal>

    <!-- Revoke Confirmation Modal -->
    <BaseModal
      :open="revokeModal.open"
      title="吊销客户端授权"
      width="sm"
      @close="revokeModal.open = false"
    >
      <div class="callout callout-danger">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          确定吊销客户端 <strong>{{ revokeModal.client?.name }}</strong> 吗？其令牌、自建与第三方邮箱授权将立即全部失效。
        </div>
      </div>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="revokeModal.submitting"
          @click="revokeModal.open = false"
        >
          取消
        </button>
        <button
          type="button"
          class="btn btn-danger"
          :disabled="revokeModal.submitting"
          @click="confirmRevoke"
        >
          <Loader2 v-if="revokeModal.submitting" :size="14" class="spin" />
          <span>{{ revokeModal.submitting ? '吊销中...' : '确认吊销' }}</span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.clients-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.callout-inline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* Authorized Clients List — Clean Focal Hierarchy */
.client-list {
  display: flex;
  flex-direction: column;
}

.client-row {
  padding: 13px 18px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  transition: background-color 0.14s ease;
}

.client-row:hover {
  background: var(--bg-hover);
}

.client-row:last-child {
  border-bottom: none;
}

.client-main {
  flex: 1;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.client-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.client-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.client-kind {
  font-size: 11.5px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-muted);
  color: var(--text-secondary);
}

.client-date {
  font-size: 12px;
  color: var(--text-muted);
}

.client-scopes {
  display: flex;
  align-items: center;
  gap: 6px 16px;
  flex-wrap: wrap;
}

.scope-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}

.scope-group + .scope-group::before {
  content: '';
  width: 1px;
  height: 12px;
  background: var(--border-default);
  margin-right: 4px;
}

.scope-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-pill-accent {
  background: var(--accent-soft);
  color: var(--accent);
}

[data-theme='dark'] .scope-pill-accent {
  color: color-mix(in srgb, var(--accent) 64%, #ffffff);
}

.scope-pill-warn {
  background: var(--warning-soft);
  color: var(--warning);
}

.scope-pill-info {
  background: var(--info-soft);
  color: var(--info);
}

.scope-perms {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.scope-empty {
  font-size: 12.5px;
  color: var(--text-muted);
}

.client-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

/* Compact Authorization Form Modal */
.modal-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.input-compact-h {
  height: 33px;
}

.btn-xs {
  height: 25px;
  padding: 0 8px;
  font-size: 12px;
  border-radius: 6px;
}

.callout-compact {
  padding: 7px 11px;
  font-size: 12px;
}

.scope-tabs {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.scope-tabs .segmented-btn {
  justify-content: center;
  padding: 6px 10px;
}

.selected-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.scope-summary {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
}

/* 4-character Compact Permission Chips */
.perm-chip-grid {
  display: grid;
  gap: 7px;
}

.perm-chip-grid-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.perm-chip-grid-4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.perm-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.perm-chip:hover {
  border-color: var(--accent-border);
}

.perm-chip.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.perm-chip.danger.checked {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}

.perm-chip input[type='checkbox'] {
  accent-color: var(--accent);
  width: 14px;
  height: 14px;
  margin: 0;
  flex-shrink: 0;
}

.perm-chip.danger input[type='checkbox'] {
  accent-color: var(--danger);
}

/* 2-column Compact Scope Mode Selector */
.mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mode-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 13px;
  font-weight: 550;
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.mode-pill:hover {
  border-color: var(--accent-border);
}

.mode-pill.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.mode-pill input[type='radio'] {
  accent-color: var(--accent);
  width: 14px;
  height: 14px;
  margin: 0;
  flex-shrink: 0;
}

/* 3-column Compact Rules Builder */
.rules-builder {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.legacy-rule-bar {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.chip-clear {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
  opacity: 0.75;
}

.chip-clear:hover {
  opacity: 1;
}

.rule-col {
  min-width: 0;
  padding: 9px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.rule-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-height: 22px;
}

.rule-col-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.rule-col-title small {
  font-weight: 500;
  color: var(--text-muted);
  margin-left: 2px;
}

.rule-filter-input {
  width: 100%;
  height: 27px;
  font-size: 12px;
}

.rule-chips {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 5px;
  min-height: 58px;
  max-height: 86px;
  overflow-y: auto;
  padding: 5px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--bg-surface);
}

.rule-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  font-size: 12px;
  cursor: pointer;
  max-width: 100%;
}

.rule-chip span:first-of-type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rule-chip.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-primary);
}

.rule-chip input[type='checkbox'] {
  accent-color: var(--accent);
  width: 13px;
  height: 13px;
  margin: 0;
  flex-shrink: 0;
}

.chip-count {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.rule-empty {
  flex: 1;
  min-height: 58px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--border-subtle);
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-muted);
}

.rule-add-row {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: auto;
}

.rule-add-input {
  flex: 1;
  min-width: 0;
  width: auto;
  height: 28px;
  padding: 4px 8px;
  font-size: 12px;
}

.picker-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.modal-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.modal-search {
  flex: 1;
  min-width: 150px;
}

.input-compact {
  height: 30px;
  width: 180px;
  font-size: 12.5px;
}

.account-picker {
  max-height: 195px;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-subtle);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.account-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 12.5px;
}

.account-check-row:hover {
  background: var(--bg-hover);
}

.account-check-row input[type='checkbox'] {
  accent-color: var(--accent);
  flex-shrink: 0;
}

.ext-email {
  flex: 1;
  min-width: 0;
}

.muted-small {
  font-size: 12px;
  color: var(--text-muted);
  max-width: 120px;
}

.token-box {
  padding: 12px 14px;
  border-radius: 9px;
  background: var(--code-bg);
  border: 1px solid var(--border-default);
  word-break: break-all;
  font-size: 13px;
  line-height: 1.55;
  user-select: all;
}

.token-copy-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 620px) {
  .perm-chip-grid-3,
  .perm-chip-grid-4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .rules-builder {
    grid-template-columns: 1fr;
  }
  .input-compact {
    width: 100%;
  }
  .scope-pill {
    max-width: 220px;
  }
}
</style>
