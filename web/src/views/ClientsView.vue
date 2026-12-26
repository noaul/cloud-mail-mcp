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
  EXTERNAL_PERMISSION_MAP,
  PERMISSION_LIST,
  PERMISSION_MAP,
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
  if (k === 'token' || k === 'bearer') return 'Bearer 令牌'
  return kind || '客户端'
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
  accountQuery: string
  onlyMatchedAccounts: boolean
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
  accountQuery: '',
  onlyMatchedAccounts: false,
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
  formModal.accountQuery = ''
  formModal.onlyMatchedAccounts = false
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
  formModal.accountQuery = ''
  formModal.onlyMatchedAccounts = false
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

function accountMatchReasons(acc: {
  id: number
  email: string
  primary: boolean
  managed: boolean
  group: string
}): string[] {
  const reasons: string[] = []
  if (formModal.mode === 'all') return ['全部自建']
  if (formModal.mode === 'managed' && acc.managed) reasons.push('托管命中')
  if (!acc.primary) {
    if (acc.group && formModal.groups.includes(acc.group)) reasons.push('分组命中')
    if (formModal.prefixes.length > 0) {
      const local = emailPrefix(acc.email)
      if (formModal.prefixes.some((p) => local.startsWith(p))) reasons.push('前缀命中')
    }
    if (formModal.suffixes.some((s) => emailSuffix(acc.email) === s)) reasons.push('后缀命中')
  }
  if (formModal.accounts.includes(acc.id)) reasons.push('精确勾选')
  return reasons
}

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

const includeManagedRule = computed({
  get: () => formModal.mode === 'managed',
  set: (checked: boolean) => {
    formModal.mode = checked ? 'managed' : 'selected'
  }
})

function selectRulesScope() {
  formModal.mode = 'selected'
}

const activeRuleChips = computed(() => {
  const chips: { key: string; label: string; tone: string }[] = []
  if (formModal.mode === 'managed') {
    chips.push({ key: 'managed', label: '所有 MCP 托管邮箱', tone: 'badge-success' })
  }
  for (const g of formModal.groups) {
    chips.push({ key: `group:${g}`, label: `分组：${g}`, tone: 'badge-info' })
  }
  for (const p of formModal.prefixes) {
    chips.push({ key: `prefix:${p}`, label: `前缀：${p}*`, tone: 'badge-accent' })
  }
  for (const s of formModal.suffixes) {
    chips.push({ key: `suffix:${s}`, label: `后缀：@${s}`, tone: 'badge-warning' })
  }
  if (formModal.accounts.length > 0) {
    chips.push({
      key: 'accounts',
      label: `精确勾选 ${formModal.accounts.length} 个邮箱`,
      tone: ''
    })
  }
  return chips
})

function clearAllScopeRules() {
  formModal.mode = 'selected'
  formModal.groups = []
  formModal.prefixes = []
  formModal.suffixes = []
  formModal.accounts = []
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

const filteredSelectableAccounts = computed(() => {
  const q = formModal.accountQuery.trim().toLowerCase()
  return props.state.accounts.filter((a) => {
    if (formModal.onlyMatchedAccounts && accountMatchReasons(a).length === 0) {
      return false
    }
    if (!q) return true
    return (
      a.email.toLowerCase().includes(q) ||
      (a.name || '').toLowerCase().includes(q) ||
      (a.group || '').toLowerCase().includes(q)
    )
  })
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

function toggleAccount(id: number) {
  const idx = formModal.accounts.indexOf(id)
  if (idx >= 0) formModal.accounts.splice(idx, 1)
  else formModal.accounts.push(id)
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

function selectAllVisibleAccounts() {
  const set = new Set(formModal.accounts)
  for (const acc of filteredSelectableAccounts.value) {
    set.add(acc.id)
  }
  formModal.accounts = Array.from(set)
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
    toast.warning('仅指定范围模式下请至少勾选一个分组、前缀或具体邮箱')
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
            <div class="client-title-line">
              <span class="client-name">{{ client.name }}</span>
              <span class="badge">{{ kindLabel(client.kind) }}</span>
              <span
                v-if="client.permissions.length === 0"
                class="badge"
              >
                自建：无权限
              </span>
              <span
                v-else
                class="badge"
                :class="
                  client.mode === 'all'
                    ? 'badge-warning'
                    : client.mode === 'managed'
                      ? 'badge-success'
                      : 'badge-accent'
                "
                :title="ACCESS_MODE_META[client.mode]?.desc"
              >
                自建：{{ ACCESS_MODE_META[client.mode]?.short || client.mode }}
              </span>

              <span
                v-if="hasActiveExtGrant(extGrantMap.get(client.id))"
                class="badge badge-info"
              >
                第三方：已授权 {{ extGrantMap.get(client.id)!.accounts.length }} 个
              </span>
              <span
                v-else-if="hasAnyExtGrant(extGrantMap.get(client.id))"
                class="badge badge-warning"
              >
                第三方：未生效
              </span>
              <span v-else class="badge">第三方：未授权</span>
            </div>

            <!-- Cloud Mail scope details -->
            <div v-if="client.permissions.length > 0" class="scope-line">
              <span class="scope-tag">自建</span>
              <div class="client-perms">
                <span
                  v-for="perm in client.permissions"
                  :key="perm"
                  class="badge"
                  :class="
                    perm === 'delete'
                      ? state.settings.allowDelete
                        ? 'badge-danger'
                        : 'badge-warning'
                      : ''
                  "
                  :title="PERMISSION_MAP[perm]?.desc"
                >
                  <span class="mono">{{ perm }}</span>
                  <span>{{ PERMISSION_MAP[perm]?.label || perm }}</span>
                </span>
                <span
                  v-for="grp in (client.mode !== 'all' ? client.groups ?? [] : []).slice(0, 4)"
                  :key="`grp-${grp}`"
                  class="badge badge-info"
                >
                  分组：{{ grp }}
                </span>
                <span
                  v-if="client.mode !== 'all' && (client.groups?.length ?? 0) > 4"
                  class="scope-accounts"
                >
                  等 {{ client.groups!.length }} 个分组
                </span>
                <span
                  v-for="pre in (client.mode !== 'all' ? client.prefixes ?? [] : []).slice(0, 4)"
                  :key="`pre-${pre}`"
                  class="badge badge-accent mono"
                >
                  前缀：{{ pre }}*
                </span>
                <span
                  v-if="client.mode !== 'all' && (client.prefixes?.length ?? 0) > 4"
                  class="scope-accounts"
                >
                  等 {{ client.prefixes!.length }} 个前缀
                </span>
                <span
                  v-if="
                    (client.mode === 'selected' || client.mode === 'managed') &&
                    client.accounts.length > 0
                  "
                  class="scope-accounts mono"
                >
                  {{
                    client.accounts
                      .slice(0, 3)
                      .map(accountEmailById)
                      .join('、')
                  }}<template v-if="client.accounts.length > 3">
                    等 {{ client.accounts.length }} 个
                  </template>
                </span>
              </div>
            </div>

            <!-- External DaMail scope details -->
            <div
              v-if="hasAnyExtGrant(extGrantMap.get(client.id))"
              class="scope-line"
            >
              <span class="scope-tag">第三方</span>
              <div class="client-perms">
                <span
                  v-for="perm in extGrantMap.get(client.id)!.permissions"
                  :key="`ext-${perm}`"
                  class="badge badge-accent"
                  :title="EXTERNAL_PERMISSION_MAP[perm]?.desc"
                >
                  <span class="mono">{{ perm }}</span>
                  <span>{{ EXTERNAL_PERMISSION_MAP[perm]?.label || perm }}</span>
                </span>
                <span
                  v-for="accId in extGrantMap.get(client.id)!.accounts.slice(0, 4)"
                  :key="accId"
                  class="badge"
                  :class="extAccountMap.has(accId) ? '' : 'badge-warning'"
                >
                  <span>{{ regionOfId(accId).label }}</span>
                  <span class="mono">
                    {{ extAccountMap.get(accId)?.email || accId }}
                  </span>
                </span>
                <span
                  v-if="extGrantMap.get(client.id)!.accounts.length > 4"
                  class="scope-accounts"
                >
                  等 {{ extGrantMap.get(client.id)!.accounts.length }} 个
                </span>
              </div>
            </div>

            <div class="client-meta">
              <span class="num">创建于 {{ formatDateTime(client.created) }}</span>
              <span class="meta-sep">·</span>
              <span class="mono">ID: {{ client.id }}</span>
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
              class="btn btn-sm"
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
          ? `${formModal.name}（${kindLabel(formModal.kind)}）`
          : '令牌仅生成时显示一次，可同时配置自建与第三方邮箱权限'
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
            class="input"
            required
            placeholder="例如：Codex、Gemini、手机客户端"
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
                  ? `${formModal.permissions.length} 项权限`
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
                  ? `${formModal.extAccounts.length} 个账号`
                  : '未授权'
              }}
            </span>
          </button>
        </div>

        <!-- TAB 1: Cloud Mail -->
        <template v-if="formModal.tab === 'cloud'">
          <div class="field">
            <div class="selected-head">
              <label class="field-label">功能权限</label>
              <button
                v-if="formModal.permissions.length > 0"
                type="button"
                class="btn btn-ghost btn-sm"
                @click="formModal.permissions = []"
              >
                清空自建权限
              </button>
            </div>
            <div class="perm-grid">
              <label
                v-for="item in PERMISSION_LIST"
                :key="item.key"
                class="perm-option"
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
                <div class="perm-text">
                  <div class="perm-head">
                    <span class="perm-label">{{ item.label }}</span>
                    <code class="mono perm-code">{{ item.key }}</code>
                  </div>
                  <div class="perm-desc">{{ item.desc }}</div>
                </div>
              </label>
            </div>

            <div
              v-if="
                formModal.permissions.includes('delete') &&
                !state.settings.allowDelete
              "
              class="callout callout-warning"
            >
              <AlertTriangle :size="16" class="callout-icon" />
              <div>
                全局删除开关当前关闭，需在「系统设置」开启后 delete 权限才会生效。
              </div>
            </div>
          </div>

          <div v-if="formModal.permissions.length > 0" class="field">
            <div class="selected-head">
              <label class="field-label">自建邮箱范围</label>
              <span v-if="state.accounts.length > 0" class="scope-summary">
                当前共命中 {{ matchedCloudCount }} / {{ state.accounts.length }} 个自建邮箱
              </span>
            </div>
            <div class="mode-list">
              <label
                class="mode-option"
                :class="{ checked: formModal.mode !== 'all' }"
              >
                <input
                  type="radio"
                  name="client-access-mode"
                  value="selected"
                  :checked="formModal.mode !== 'all'"
                  @change="selectRulesScope"
                />
                <div>
                  <div class="mode-label">按筛选规则指定范围（推荐）</div>
                  <div class="mode-desc">
                    自由组合下方规则（满足任一条件即可访问），精准隔离可见邮箱
                  </div>
                </div>
              </label>

              <label
                class="mode-option"
                :class="{ checked: formModal.mode === 'all' }"
              >
                <input
                  type="radio"
                  name="client-access-mode"
                  value="all"
                  :checked="formModal.mode === 'all'"
                  @change="formModal.mode = 'all'"
                />
                <div>
                  <div class="mode-label">全部自建邮箱</div>
                  <div class="mode-desc">
                    包含主账号在内的所有自建邮箱（不含第三方外部邮箱）
                  </div>
                </div>
              </label>
            </div>
          </div>

          <div
            v-if="formModal.permissions.length > 0 && formModal.mode !== 'all'"
            class="rules-builder"
          >
            <!-- Active rule summary bar -->
            <div class="rules-summary-box">
              <div class="rules-summary-head">
                <span class="rules-summary-title">已生效筛选规则（满足任意一条即可访问）</span>
                <button
                  v-if="activeRuleChips.length > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="clearAllScopeRules"
                >
                  清空全部规则
                </button>
              </div>
              <div v-if="activeRuleChips.length > 0" class="rules-chip-bar">
                <template v-for="(chip, idx) in activeRuleChips" :key="chip.key">
                  <span v-if="idx > 0" class="rules-or">或</span>
                  <span class="badge" :class="chip.tone">{{ chip.label }}</span>
                </template>
              </div>
              <div v-else class="rule-empty">
                当前未设置规则：请至少开启“包含所有托管邮箱”，或选择分组、前缀、精确邮箱中的任意一项。
              </div>
            </div>

            <!-- Rule 1: Managed mailboxes shortcut -->
            <label v-if="false" class="managed-rule-toggle" :class="{ checked: includeManagedRule }">
              <input v-model="includeManagedRule" type="checkbox" />
              <div>
                <div class="mode-label">规则 1：包含所有 MCP 托管邮箱</div>
                <div class="mode-desc">
                  开启后自动涵盖所有通过 MCP 创建的托管地址；若只想授权指定分组或前缀，请取消勾选。
                </div>
              </div>
            </label>

            <!-- Rule 2: Group multi-select -->
            <div class="field">
              <div class="selected-head">
                <label class="field-label">
                  规则 2：按分组匹配（已选 {{ formModal.groups.length }} 个，不含主账号）
                </label>
                <button
                  v-if="formModal.groups.length > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="formModal.groups = []"
                >
                  清空分组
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
              <div v-else class="rule-empty">暂无已有分组，可在下方预填分组名。</div>

              <div class="rule-add-row">
                <input
                  v-model="formModal.customGroupInput"
                  type="text"
                  class="input input-compact rule-add-input"
                  placeholder="输入自定义分组名（回车添加）"
                  @keydown.enter.prevent="addCustomGroup"
                />
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="!formModal.customGroupInput.trim()"
                  @click="addCustomGroup"
                >
                  添加分组
                </button>
              </div>
            </div>

            <!-- Rule 3: Prefix multi-select -->
            <div class="field">
              <div class="selected-head">
                <label class="field-label">
                  规则 3：按前缀匹配（已选 {{ formModal.prefixes.length }} 个，匹配开头，不含主账号）
                </label>
                <div class="picker-tools">
                  <input
                    v-if="availablePrefixes.length > 8 || formModal.prefixQuery"
                    v-model="formModal.prefixQuery"
                    type="search"
                    class="input input-compact"
                    placeholder="筛选已有前缀..."
                  />
                  <button
                    v-if="formModal.prefixes.length > 0"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    @click="formModal.prefixes = []"
                  >
                    清空前缀
                  </button>
                </div>
              </div>

              <div v-if="availablePrefixes.length > 0" class="rule-chips">
                <label
                  v-for="item in availablePrefixes"
                  :key="item.prefix"
                  class="rule-chip mono"
                  :class="{ checked: formModal.prefixes.includes(item.prefix) }"
                  :title="`匹配所有以 ${item.prefix} 开头的非主自建邮箱`"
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
                {{ formModal.prefixQuery ? '没有匹配的已有前缀。' : '暂无可选前缀，可在下方直接输入前缀。' }}
              </div>

              <div class="rule-add-row">
                <input
                  v-model="formModal.customPrefixInput"
                  type="text"
                  class="input input-compact rule-add-input mono"
                  placeholder="输入自定义开头前缀，支持逗号/空格分隔（如 vip, team_）"
                  @keydown.enter.prevent="addCustomPrefix"
                />
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="!formModal.customPrefixInput.trim()"
                  @click="addCustomPrefix"
                >
                  添加前缀
                </button>
              </div>
            </div>

            <!-- Rule 4: Domain suffix multi-select -->
            <div class="field rule-suffix-field">
              <div class="selected-head">
                <label class="field-label">
                  规则 4：按后缀匹配（已选 {{ formModal.suffixes.length }} 个，不含主账号）
                </label>
                <button
                  v-if="formModal.suffixes.length > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="formModal.suffixes = []"
                >
                  清空后缀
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
              <div class="rule-add-row">
                <input
                  v-model="formModal.customSuffixInput"
                  type="text"
                  class="input input-compact rule-add-input mono"
                  placeholder="输入邮箱后缀（如 example.org）"
                  @keydown.enter.prevent="addCustomSuffix"
                />
                <button
                  type="button"
                  class="btn btn-sm"
                  :disabled="!formModal.customSuffixInput.trim()"
                  @click="addCustomSuffix"
                >
                  添加后缀
                </button>
              </div>
            </div>

            <!-- Rule 4: Individual accounts picker -->
            <div v-if="false" class="field">
              <div class="selected-head">
                <label class="field-label">
                  规则 4：精确勾选自建邮箱（已选 {{ formModal.accounts.length }} 个，可含主账号）
                </label>
                <div class="picker-tools">
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :class="{ 'btn-active-filter': formModal.onlyMatchedAccounts }"
                    @click="formModal.onlyMatchedAccounts = !formModal.onlyMatchedAccounts"
                  >
                    {{ formModal.onlyMatchedAccounts ? '显示全部' : '仅看已命中' }}
                  </button>
                  <button
                    v-if="filteredSelectableAccounts.length > 0"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    @click="selectAllVisibleAccounts"
                  >
                    全选当前
                  </button>
                  <button
                    v-if="formModal.accounts.length > 0"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    @click="clearSelectedAccounts"
                  >
                    清空勾选
                  </button>
                  <input
                    v-model="formModal.accountQuery"
                    type="search"
                    class="input input-compact"
                    placeholder="筛选自建邮箱..."
                  />
                </div>
              </div>

              <div v-if="state.accounts.length === 0" class="callout">
                暂无可选邮箱，可先在「自建邮箱」页面创建。
              </div>

              <div v-else-if="filteredSelectableAccounts.length === 0" class="rule-empty">
                当前筛选条件下无匹配邮箱。
              </div>

              <div v-else class="account-picker">
                <label
                  v-for="acc in filteredSelectableAccounts"
                  :key="acc.id"
                  class="account-check-row"
                >
                  <input
                    type="checkbox"
                    :checked="formModal.accounts.includes(acc.id)"
                    @change="toggleAccount(acc.id)"
                  />
                  <span class="mono truncate">{{ acc.email }}</span>
                  <span v-if="acc.primary" class="badge badge-accent">主账号</span>
                  <span v-else-if="acc.managed" class="badge badge-success">托管</span>
                  <span v-if="acc.group" class="badge">{{ acc.group }}</span>
                  <span
                    v-for="reason in accountMatchReasons(acc).filter((r) => r !== '精确勾选')"
                    :key="reason"
                    class="badge badge-info"
                  >
                    {{ reason }}
                  </span>
                </label>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 2: External DaMail -->
        <template v-else>
          <div class="field">
            <div class="selected-head">
              <label class="field-label">
                外部邮箱账号（已选 {{ formModal.extAccounts.length }} 个）
              </label>
              <div class="picker-tools">
                <button
                  v-if="filteredSelectableExtAccounts.length > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="selectAllVisibleExtAccounts"
                >
                  全选当前
                </button>
                <button
                  v-if="
                    formModal.extAccounts.length > 0 ||
                    formModal.extPermissions.length > 0
                  "
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="clearExtSelection"
                >
                  清空第三方授权
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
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
                placeholder="筛选外部邮箱或名称..."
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
              class="callout"
            >
              <Loader2 :size="15" class="spin callout-icon" />
              <span>正在加载第三方邮箱列表...</span>
            </div>

            <div
              v-else-if="
                extAccounts.length === 0 && modalOfflineExtIds.length === 0
              "
              class="callout"
            >
              {{
                extErrors.length > 0 || extRequestError
                  ? '外部邮箱站点当前不可达，暂无法拉取在线列表。'
                  : '暂无外部邮箱账号，请先在国内或国外 DaMail 站点添加邮箱。'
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

          <div class="field">
            <label class="field-label">
              第三方邮箱权限（不支持直接发信与删除）
            </label>
            <div class="perm-grid">
              <label
                v-for="item in EXTERNAL_PERMISSION_LIST"
                :key="item.key"
                class="perm-option"
                :class="{ checked: formModal.extPermissions.includes(item.key) }"
              >
                <input
                  type="checkbox"
                  :checked="formModal.extPermissions.includes(item.key)"
                  @change="toggleExtPermission(item.key)"
                />
                <div class="perm-text">
                  <div class="perm-head">
                    <span class="perm-label">{{ item.label }}</span>
                    <code class="mono perm-code">{{ item.key }}</code>
                  </div>
                  <div class="perm-desc">{{ item.desc }}</div>
                </div>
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

.client-list {
  display: flex;
  flex-direction: column;
}

.client-row {
  padding: 16px 18px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.client-row:last-child {
  border-bottom: none;
}

.client-main {
  flex: 1;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.client-title-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.client-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.scope-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.scope-tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  min-width: 38px;
  padding-top: 3px;
  flex-shrink: 0;
}

.scope-accounts {
  font-size: 12px;
  color: var(--text-secondary);
}

.client-perms {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.client-meta {
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.meta-sep {
  opacity: 0.5;
}

.client-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rules-builder {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 14px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.rules-builder > .rules-summary-box,
.rules-builder > .managed-rule-toggle {
  grid-column: 1 / -1;
}

.rules-builder > .field {
  min-width: 0;
  padding: 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-subtle);
}

.rules-builder > .field .field-label {
  font-size: 12px;
  line-height: 1.35;
}

.rules-builder > .field .rule-chips {
  max-height: 72px;
  padding: 4px;
}

.rules-summary-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.rules-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.rules-summary-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.rules-chip-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.rules-or {
  font-size: 11.5px;
  color: var(--text-muted);
}

.managed-rule-toggle {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  cursor: pointer;
}

.managed-rule-toggle.checked {
  border-color: var(--accent-border);
  background: color-mix(in srgb, var(--accent) 6%, var(--bg-surface));
}

.managed-rule-toggle input {
  margin-top: 3px;
  accent-color: var(--accent);
}

.btn-active-filter {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.scope-tabs {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.scope-tabs .segmented-btn {
  justify-content: center;
  padding: 7px 10px;
}

.perm-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.perm-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.perm-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.perm-code {
  font-size: 11px;
  color: var(--text-muted);
}

.perm-desc {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}

.mode-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mode-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  cursor: pointer;
}

.mode-option.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.mode-option input[type='radio'] {
  margin-top: 3px;
  accent-color: var(--accent);
}

.mode-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.mode-desc {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}

.selected-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.scope-summary {
  font-size: 12px;
  color: var(--text-muted);
}

.rule-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 112px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-subtle);
}

.rule-suffix-field {
  grid-column: 3;
}

.rule-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  font-size: 12.5px;
  cursor: pointer;
}

.rule-chip.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-primary);
}

.rule-chip input[type='checkbox'] {
  accent-color: var(--accent);
  margin: 0;
}

.chip-count {
  font-size: 11px;
  color: var(--text-muted);
}

.rule-empty {
  font-size: 12px;
  color: var(--text-muted);
}

.rule-add-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rule-add-input {
  flex: 1;
  width: auto;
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
  min-width: 160px;
}

.input-compact {
  height: 30px;
  width: 190px;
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
  padding: 7px 9px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 13px;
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

@media (max-width: 560px) {
  .scope-tabs {
    grid-template-columns: 1fr;
  }
  .input-compact {
    width: 100%;
  }
  .rules-builder {
    grid-template-columns: 1fr;
  }
  .rule-suffix-field {
    grid-column: auto;
  }
}
</style>
