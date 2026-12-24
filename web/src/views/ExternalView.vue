<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  WifiOff
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import {
  EXTERNAL_PERMISSION_LIST,
  EXTERNAL_PERMISSION_MAP,
  type AppState,
  type Client,
  type ExternalAccount,
  type ExternalGrant,
  type ExternalListResponse,
  type ExternalPermission,
  type NavTab
} from '../types'
import { ApiError, postExternalGrant, postExternalList } from '../api'
import {
  copyToClipboard,
  formatDateTime,
  formatNumber,
  formatShortTime
} from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'navigate', tab: NavTab): void
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const PORTALS = [
  {
    key: 'cn',
    region: '国内',
    name: '国内第三方邮箱入口',
    host: 'damail.uov.me',
    url: 'https://damail.uov.me',
    desc: '添加国内第三方邮箱账号，查看并审批待发送草稿',
    badgeClass: 'badge-info'
  },
  {
    key: 'global',
    region: '国外',
    name: '国外第三方邮箱入口',
    host: 'dmails.uov.me',
    url: 'https://dmails.uov.me',
    desc: '添加国外第三方邮箱账号，查看并审批待发送草稿',
    badgeClass: 'badge-accent'
  }
] as const

const VALID_EXTERNAL_PERMS = new Set<string>(
  EXTERNAL_PERMISSION_LIST.map((item) => item.key)
)

const loading = ref(false)
const hasLoaded = ref(false)
const configured = ref(true)
const accounts = ref<ExternalAccount[]>([])
const grants = ref<ExternalGrant[]>([])
const errors = ref<string[]>([])
const requestError = ref('')
const lastUpdatedAt = ref<number | null>(null)

let requestSeq = 0

function regionOfId(id: string): {
  key: string
  label: string
  host: string
  badgeClass: string
} {
  const idx = id.indexOf(':')
  const prefix = idx > 0 ? id.slice(0, idx).toLowerCase() : ''
  if (prefix === 'cn') {
    return {
      key: 'cn',
      label: '国内',
      host: 'damail.uov.me',
      badgeClass: 'badge-info'
    }
  }
  if (prefix === 'global') {
    return {
      key: 'global',
      label: '国外',
      host: 'dmails.uov.me',
      badgeClass: 'badge-accent'
    }
  }
  return {
    key: prefix || 'other',
    label: prefix ? prefix.toUpperCase() : '第三方',
    host: '',
    badgeClass: ''
  }
}

function normalizeExternal(raw: ExternalListResponse) {
  configured.value = Boolean(raw?.configured)
  accounts.value = Array.isArray(raw?.accounts)
    ? raw.accounts.map((acc) => ({
        id: String(acc.id ?? ''),
        email: String(acc.email ?? ''),
        name: String(acc.name ?? ''),
        unread: Number.isFinite(Number(acc.unread)) ? Number(acc.unread) : 0
      }))
    : []
  grants.value = Array.isArray(raw?.grants)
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
  errors.value = Array.isArray(raw?.errors)
    ? raw.errors.map(String).filter(Boolean)
    : []
}

async function loadExternal(manual = false) {
  const seq = ++requestSeq
  loading.value = true
  requestError.value = ''

  try {
    const res = await postExternalList()
    if (seq !== requestSeq) return
    normalizeExternal(res)
    hasLoaded.value = true
    lastUpdatedAt.value = Date.now()
    if (manual) {
      if (errors.value.length > 0) {
        toast.warning('第三方邮箱已刷新，但部分外部站点不可用')
      } else {
        toast.success('第三方邮箱列表已刷新')
      }
    }
  } catch (err) {
    if (seq !== requestSeq) return
    if (err instanceof ApiError && err.status === 401) {
      emit('unauthorized')
      return
    }
    const msg =
      err instanceof ApiError
        ? err.message
        : '无法获取第三方邮箱数据，当前已进入离线降级模式'
    requestError.value = msg
    if (manual) {
      toast.error(msg)
    }
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

onMounted(() => {
  loadExternal(false)
})

onBeforeUnmount(() => {
  requestSeq += 1
})

function handleActionError(err: unknown, fallback: string) {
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

function kindLabel(kind: string): string {
  const k = (kind || '').toLowerCase()
  if (k === 'oauth') return 'OAuth'
  if (k === 'token' || k === 'bearer') return 'Bearer 令牌'
  return kind || '客户端'
}

const accountMap = computed(() => {
  const map = new Map<string, ExternalAccount>()
  for (const acc of accounts.value) {
    map.set(acc.id, acc)
  }
  return map
})

const grantMap = computed(() => {
  const map = new Map<string, ExternalGrant>()
  for (const g of grants.value) {
    map.set(g.clientId, g)
  }
  return map
})

const sortedClients = computed(() =>
  [...props.state.clients].sort((a, b) => b.created - a.created)
)

const clientIdSet = computed(() => new Set(props.state.clients.map((c) => c.id)))

const orphanGrants = computed(() =>
  grants.value.filter(
    (g) =>
      !clientIdSet.value.has(g.clientId) &&
      (g.accounts.length > 0 || g.permissions.length > 0)
  )
)

function hasActiveGrant(grant?: ExternalGrant | null): boolean {
  return Boolean(
    grant && grant.accounts.length > 0 && grant.permissions.length > 0
  )
}

function hasAnyGrantRecord(grant?: ExternalGrant | null): boolean {
  return Boolean(
    grant && (grant.accounts.length > 0 || grant.permissions.length > 0)
  )
}

const accountClientsMap = computed(() => {
  const map = new Map<string, Client[]>()
  for (const client of sortedClients.value) {
    const g = grantMap.value.get(client.id)
    if (!hasActiveGrant(g) || !g) continue
    for (const accId of g.accounts) {
      const list = map.get(accId) ?? []
      list.push(client)
      map.set(accId, list)
    }
  }
  return map
})

// Account search & region filter
const accountQuery = ref('')
const regionFilter = ref<'all' | 'cn' | 'global'>('all')

const regionCounts = computed(() => {
  let cn = 0
  let global = 0
  for (const acc of accounts.value) {
    const r = regionOfId(acc.id).key
    if (r === 'cn') cn += 1
    else if (r === 'global') global += 1
  }
  return { all: accounts.value.length, cn, global }
})

const filteredAccounts = computed(() => {
  const q = accountQuery.value.trim().toLowerCase()
  return accounts.value.filter((acc) => {
    if (regionFilter.value !== 'all' && regionOfId(acc.id).key !== regionFilter.value) {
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

const totalUnread = computed(() =>
  accounts.value.reduce((sum, acc) => sum + Math.max(0, acc.unread || 0), 0)
)

const unreadAccountCount = computed(
  () => accounts.value.filter((acc) => acc.unread > 0).length
)

const authorizedClientCount = computed(
  () =>
    sortedClients.value.filter((c) => hasActiveGrant(grantMap.value.get(c.id)))
      .length
)

const connectionBadge = computed(() => {
  if (loading.value && !hasLoaded.value) {
    return { label: '正在按需加载', tone: 'badge-info', icon: 'loading' as const }
  }
  if (requestError.value) {
    return { label: '离线降级', tone: 'badge-danger', icon: 'offline' as const }
  }
  if (hasLoaded.value && !configured.value) {
    return { label: '未配置', tone: 'badge-warning', icon: 'warn' as const }
  }
  if (errors.value.length > 0) {
    return { label: '部分站点离线', tone: 'badge-warning', icon: 'warn' as const }
  }
  if (hasLoaded.value) {
    return { label: '已连接', tone: 'badge-success', icon: 'ok' as const }
  }
  return { label: '待加载', tone: '', icon: 'warn' as const }
})

async function handleCopyEmail(email: string) {
  const ok = await copyToClipboard(email)
  if (ok) toast.success(`已复制 ${email}`)
  else toast.error('复制失败')
}

function resetAccountFilters() {
  accountQuery.value = ''
  regionFilter.value = 'all'
}

// Local grant state update helper (so UI updates immediately even if upstream refresh is degraded)
function applyLocalGrant(
  clientId: string,
  nextAccounts: string[],
  nextPermissions: string[]
) {
  const rest = grants.value.filter((g) => g.clientId !== clientId)
  if (nextAccounts.length > 0 || nextPermissions.length > 0) {
    rest.push({
      clientId,
      accounts: [...nextAccounts],
      permissions: [...nextPermissions]
    })
  }
  grants.value = rest
}

// Edit Client External Grant Modal
const editModal = reactive<{
  open: boolean
  client: Client | null
  accounts: string[]
  initialOfflineIds: string[]
  permissions: ExternalPermission[]
  accountQuery: string
  regionFilter: 'all' | 'cn' | 'global'
  submitting: boolean
  revoking: boolean
}>({
  open: false,
  client: null,
  accounts: [],
  initialOfflineIds: [],
  permissions: [],
  accountQuery: '',
  regionFilter: 'all',
  submitting: false,
  revoking: false
})

function openEditGrant(client: Client) {
  const current = grantMap.value.get(client.id)
  const existing = accountMap.value
  editModal.client = client
  editModal.accounts = current ? [...current.accounts] : []
  editModal.initialOfflineIds = editModal.accounts.filter(
    (id) => !existing.has(id)
  )
  editModal.permissions = current
    ? (current.permissions.filter((p): p is ExternalPermission =>
        VALID_EXTERNAL_PERMS.has(p)
      ))
    : []
  editModal.accountQuery = ''
  editModal.regionFilter = 'all'
  editModal.open = true
}

const modalOfflineAccountIds = computed(() => {
  const existing = accountMap.value
  const set = new Set<string>(
    editModal.initialOfflineIds.filter((id) => !existing.has(id))
  )
  for (const id of editModal.accounts) {
    if (!existing.has(id)) set.add(id)
  }
  return Array.from(set)
})

const modalFilteredAccounts = computed(() => {
  const q = editModal.accountQuery.trim().toLowerCase()
  return accounts.value.filter((acc) => {
    if (
      editModal.regionFilter !== 'all' &&
      regionOfId(acc.id).key !== editModal.regionFilter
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

function toggleModalAccount(id: string) {
  const idx = editModal.accounts.indexOf(id)
  if (idx >= 0) editModal.accounts.splice(idx, 1)
  else editModal.accounts.push(id)
}

function toggleModalPermission(key: ExternalPermission) {
  const idx = editModal.permissions.indexOf(key)
  if (idx >= 0) editModal.permissions.splice(idx, 1)
  else editModal.permissions.push(key)
}

function selectAllVisibleAccounts() {
  const set = new Set(editModal.accounts)
  for (const acc of modalFilteredAccounts.value) {
    set.add(acc.id)
  }
  editModal.accounts = Array.from(set)
}

function clearModalAccounts() {
  editModal.accounts = []
}

const modalSelectedOfflineIds = computed(() => {
  const existing = accountMap.value
  return editModal.accounts.filter((id) => !existing.has(id))
})

const modalHalfConfigured = computed(
  () =>
    (editModal.accounts.length > 0 && editModal.permissions.length === 0) ||
    (editModal.accounts.length === 0 && editModal.permissions.length > 0)
)

const modalCanClear = computed(() => {
  if (!editModal.client) return false
  return (
    editModal.accounts.length > 0 ||
    editModal.permissions.length > 0 ||
    hasAnyGrantRecord(grantMap.value.get(editModal.client.id))
  )
})

async function submitEditGrant() {
  if (!editModal.client || editModal.submitting || editModal.revoking) return
  if (modalHalfConfigured.value) {
    toast.warning('请同时勾选至少一个外部账号和至少一项权限，或点击「清空撤销」')
    return
  }

  const clientId = editModal.client.id
  const clientName = editModal.client.name
  const cleanAccounts = [...new Set(editModal.accounts)]
  const cleanPerms = [
    ...new Set(
      editModal.permissions.filter((p) => VALID_EXTERNAL_PERMS.has(p))
    )
  ]

  editModal.submitting = true
  try {
    await postExternalGrant({
      clientId,
      accounts: cleanAccounts,
      permissions: cleanPerms
    })
    applyLocalGrant(clientId, cleanAccounts, cleanPerms)
    editModal.open = false
    toast.success(
      cleanAccounts.length === 0
        ? `已撤销「${clientName}」的第三方邮箱授权`
        : `已保存「${clientName}」的第三方邮箱授权`
    )
    void loadExternal(false)
  } catch (err) {
    handleActionError(err, '保存第三方邮箱授权失败')
  } finally {
    editModal.submitting = false
  }
}

async function clearAndRevokeInModal() {
  if (!editModal.client || editModal.submitting || editModal.revoking) return
  const clientId = editModal.client.id
  const clientName = editModal.client.name
  editModal.revoking = true
  try {
    await postExternalGrant({
      clientId,
      accounts: [],
      permissions: []
    })
    applyLocalGrant(clientId, [], [])
    editModal.accounts = []
    editModal.permissions = []
    editModal.open = false
    toast.success(`已清空并撤销「${clientName}」的第三方邮箱授权`)
    void loadExternal(false)
  } catch (err) {
    handleActionError(err, '撤销第三方邮箱授权失败')
  } finally {
    editModal.revoking = false
  }
}

// Quick Row-level Revoke Confirm Modal
const revokeModal = reactive<{
  open: boolean
  clientId: string
  clientName: string
  submitting: boolean
}>({
  open: false,
  clientId: '',
  clientName: '',
  submitting: false
})

function openRevokeModal(clientId: string, clientName: string) {
  revokeModal.clientId = clientId
  revokeModal.clientName = clientName
  revokeModal.open = true
}

async function confirmRevoke() {
  if (!revokeModal.clientId || revokeModal.submitting) return
  revokeModal.submitting = true
  try {
    await postExternalGrant({
      clientId: revokeModal.clientId,
      accounts: [],
      permissions: []
    })
    const name = revokeModal.clientName
    applyLocalGrant(revokeModal.clientId, [], [])
    revokeModal.open = false
    toast.success(`已清空并撤销「${name}」的第三方邮箱授权`)
    void loadExternal(false)
  } catch (err) {
    handleActionError(err, '撤销第三方邮箱授权失败')
  } finally {
    revokeModal.submitting = false
  }
}
</script>

<template>
  <div class="external-view">
    <!-- Top Portal Links & Refresh Strip -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <Globe :size="16" />
            <span>第三方邮箱入口与状态</span>
          </h2>
          <p class="card-subtitle">
            添加外部邮箱账号及审批发件草稿，请前往对应的国内或国外站点操作
          </p>
        </div>

        <div class="header-actions">
          <span class="badge" :class="connectionBadge.tone">
            <Loader2
              v-if="connectionBadge.icon === 'loading'"
              :size="12"
              class="spin"
            />
            <WifiOff
              v-else-if="connectionBadge.icon === 'offline'"
              :size="12"
            />
            <CheckCircle2
              v-else-if="connectionBadge.icon === 'ok'"
              :size="12"
            />
            <AlertTriangle v-else :size="12" />
            <span>{{ connectionBadge.label }}</span>
          </span>

          <span v-if="lastUpdatedAt" class="sync-stamp num">
            刷新于 {{ formatShortTime(lastUpdatedAt) }}
          </span>

          <button
            type="button"
            class="btn btn-sm"
            :disabled="loading"
            @click="loadExternal(true)"
          >
            <RefreshCw :size="13" :class="{ spin: loading }" />
            <span>{{ loading ? '加载中...' : '刷新' }}</span>
          </button>
        </div>
      </div>

      <div class="card-body portal-body">
        <div class="portal-grid">
          <a
            v-for="portal in PORTALS"
            :key="portal.key"
            :href="portal.url"
            target="_blank"
            rel="noopener noreferrer"
            class="portal-card"
          >
            <div class="portal-card-top">
              <div class="portal-card-title-row">
                <span class="badge" :class="portal.badgeClass">
                  {{ portal.region }}
                </span>
                <span class="portal-name">{{ portal.name }}</span>
              </div>
              <ExternalLink :size="15" class="portal-link-ico" />
            </div>
            <div class="portal-host mono">{{ portal.url }}</div>
            <div class="portal-desc">{{ portal.desc }}</div>
          </a>
        </div>

        <div class="callout callout-info">
          <ShieldCheck :size="16" class="callout-icon" />
          <div>
            <strong>权限隔离说明：</strong>
            第三方邮箱默认<strong>无任何授权</strong>，即使客户端在原 Cloud Mail 中开启了「全部邮箱」模式也不会自动覆盖第三方邮箱。此处仅支持按 MCP 客户端单独授予
            <code class="mono">read</code>（读取）、
            <code class="mono">attachment</code>（附件）、
            <code class="mono">manage</code>（已读/星标）与
            <code class="mono">draft</code>（草稿与提交审批），<strong>不包括直接发送与删除</strong>。
          </div>
        </div>
      </div>
    </section>

    <!-- Offline / Request Error Banner -->
    <div v-if="requestError" class="callout callout-danger banner-with-action">
      <WifiOff :size="17" class="callout-icon" />
      <div class="banner-text">
        <strong>第三方邮箱服务暂时不可达（已离线降级）</strong>
        <div>{{ requestError }}</div>
        <div v-if="hasLoaded" class="banner-sub">
          当前保留展示上次成功加载的账号与授权信息，你仍可通过上方入口访问国内/国外站点。
        </div>
      </div>
      <button
        type="button"
        class="btn btn-sm"
        :disabled="loading"
        @click="loadExternal(true)"
      >
        <RefreshCw :size="13" :class="{ spin: loading }" />
        <span>重试</span>
      </button>
    </div>

    <!-- Partial Upstream Errors (Degraded Mode) -->
    <div
      v-if="errors.length > 0"
      class="callout callout-warning banner-with-action"
    >
      <AlertTriangle :size="17" class="callout-icon" />
      <div class="banner-text">
        <strong>部分外部邮箱站点离线或请求失败（已降级展示可用数据）</strong>
        <ul class="error-list">
          <li v-for="(errMsg, idx) in errors" :key="idx">{{ errMsg }}</li>
        </ul>
      </div>
      <button
        type="button"
        class="btn btn-sm"
        :disabled="loading"
        @click="loadExternal(true)"
      >
        <RefreshCw :size="13" :class="{ spin: loading }" />
        <span>重新加载</span>
      </button>
    </div>

    <!-- Unconfigured Notice -->
    <div v-if="hasLoaded && !configured" class="callout callout-warning">
      <AlertTriangle :size="17" class="callout-icon" />
      <div>
        后端尚未配置第三方邮箱连接参数。完成配置后点击右上角「刷新」即可按需同步国内/国外外部账号；你仍可通过上方入口管理外部邮箱账号与审批。
      </div>
    </div>

    <!-- Summary KPIs -->
    <section class="kpi-grid-3">
      <div class="kpi-card">
        <div class="kpi-head">
          <span>外部邮箱账号</span>
          <Mail :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(accounts.length) }}</div>
        <div class="kpi-meta">
          国内 {{ formatNumber(regionCounts.cn) }} · 国外 {{ formatNumber(regionCounts.global) }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>外部未读邮件</span>
          <Globe :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(totalUnread) }}</div>
        <div class="kpi-meta">
          {{
            unreadAccountCount > 0
              ? `${formatNumber(unreadAccountCount)} 个账号有未读邮件`
              : '暂无未读邮件'
          }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>已授权 MCP 客户端</span>
          <KeyRound :size="16" />
        </div>
        <div class="kpi-value">
          <span>{{ formatNumber(authorizedClientCount) }}</span>
          <span class="kpi-slash">/</span>
          <span>{{ formatNumber(sortedClients.length) }}</span>
        </div>
        <div class="kpi-meta">默认无授权，需按客户端单独配置</div>
      </div>
    </section>

    <!-- External Accounts List -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <Mail :size="16" />
            <span>外部邮箱账号</span>
          </h2>
          <p class="card-subtitle">
            展示已同步的国内 / 国外第三方邮箱地址、未读数及已授权的 MCP 客户端
          </p>
        </div>
        <span class="badge num">共 {{ filteredAccounts.length }} / {{ accounts.length }} 个</span>
      </div>

      <div v-if="accounts.length > 0" class="accounts-toolbar">
        <div class="search-box">
          <Search :size="15" class="search-box-icon" />
          <input
            v-model="accountQuery"
            type="search"
            class="input"
            placeholder="搜索邮箱地址、名称或账号 ID..."
          />
        </div>

        <div class="segmented" role="tablist" aria-label="站点区域筛选">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: regionFilter === 'all' }"
            @click="regionFilter = 'all'"
          >
            <span>全部</span>
            <span class="segmented-count">{{ regionCounts.all }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: regionFilter === 'cn' }"
            @click="regionFilter = 'cn'"
          >
            <span>国内</span>
            <span class="segmented-count">{{ regionCounts.cn }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: regionFilter === 'global' }"
            @click="regionFilter = 'global'"
          >
            <span>国外</span>
            <span class="segmented-count">{{ regionCounts.global }}</span>
          </button>
        </div>
      </div>

      <!-- Initial Loading State -->
      <div v-if="loading && !hasLoaded" class="empty-state">
        <div class="empty-state-icon">
          <Loader2 :size="18" class="spin" />
        </div>
        <div class="empty-state-title">正在加载第三方邮箱...</div>
        <div class="empty-state-desc">
          按需拉取国内与国外外部邮箱账号、未读数及当前客户端授权状态。
        </div>
      </div>

      <!-- Offline Empty State -->
      <div v-else-if="!hasLoaded && requestError" class="empty-state">
        <div class="empty-state-icon">
          <WifiOff :size="18" />
        </div>
        <div class="empty-state-title">暂无法获取外部邮箱列表</div>
        <div class="empty-state-desc">
          {{ requestError }}
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          style="margin-top: 6px"
          :disabled="loading"
          @click="loadExternal(true)"
        >
          <RefreshCw :size="13" />
          <span>重试加载</span>
        </button>
      </div>

      <!-- Empty / No Match -->
      <div v-else-if="filteredAccounts.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <Mail :size="18" />
        </div>
        <div class="empty-state-title">
          {{
            accounts.length === 0
              ? !configured
                ? '尚未配置第三方邮箱'
                : errors.length > 0
                  ? '外部站点当前不可达'
                  : '暂无外部邮箱账号'
              : '没有匹配的外部账号'
          }}
        </div>
        <div class="empty-state-desc">
          {{
            accounts.length === 0
              ? !configured
                ? '后端完成第三方邮箱配置后点击「刷新」即可查看外部账号。'
                : errors.length > 0
                  ? '请稍后点击「刷新」重试，或直接打开上方国内/国外站点检查状态。'
                  : '请先前往上方国内（damail.uov.me）或国外（dmails.uov.me）站点添加第三方邮箱账号，再返回此处刷新。'
              : '请尝试清空搜索关键词或切换区域筛选。'
          }}
        </div>
        <button
          v-if="accounts.length > 0"
          type="button"
          class="btn btn-sm"
          style="margin-top: 6px"
          @click="resetAccountFilters"
        >
          重置筛选
        </button>
      </div>

      <!-- Accounts Table -->
      <div v-else class="table-wrap">
        <table class="data-table ext-accounts-table">
          <thead>
            <tr>
              <th>邮箱地址</th>
              <th>名称</th>
              <th>未读</th>
              <th>已授权客户端</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="acc in filteredAccounts" :key="acc.id">
              <td>
                <div class="email-cell">
                  <button
                    type="button"
                    class="email-copy-btn mono"
                    title="点击复制邮箱地址"
                    @click="handleCopyEmail(acc.email)"
                  >
                    <span>{{ acc.email }}</span>
                    <Copy :size="12" class="copy-ico" />
                  </button>
                  <div class="email-tags">
                    <span
                      class="badge"
                      :class="regionOfId(acc.id).badgeClass"
                    >
                      {{ regionOfId(acc.id).label }}
                    </span>
                    <span class="badge mono">{{ acc.id }}</span>
                  </div>
                </div>
              </td>
              <td data-title="名称">{{ acc.name || '—' }}</td>
              <td class="num" data-title="未读">
                <span v-if="acc.unread > 0" class="badge badge-info">
                  {{ formatNumber(acc.unread) }}
                </span>
                <span v-else class="muted-text">0</span>
              </td>
              <td data-title="已授权客户端">
                <div
                  v-if="(accountClientsMap.get(acc.id)?.length ?? 0) > 0"
                  class="granted-clients-wrap"
                >
                  <span
                    v-for="client in accountClientsMap.get(acc.id)!.slice(0, 3)"
                    :key="client.id"
                    class="badge badge-success"
                  >
                    {{ client.name }}
                  </span>
                  <span
                    v-if="accountClientsMap.get(acc.id)!.length > 3"
                    class="badge"
                  >
                    等 {{ accountClientsMap.get(acc.id)!.length }} 个
                  </span>
                </div>
                <span v-else class="muted-text">未授权</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Per-MCP-Client Authorization -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <KeyRound :size="16" />
            <span>MCP 客户端第三方授权</span>
          </h2>
          <p class="card-subtitle">
            按 MCP 客户端单独选择可访问的外部账号与权限；默认无授权，支持随时保存或清空撤销
          </p>
        </div>
        <button
          type="button"
          class="btn btn-sm"
          @click="emit('navigate', 'clients')"
        >
          <span>管理客户端</span>
        </button>
      </div>

      <div v-if="sortedClients.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <KeyRound :size="18" />
        </div>
        <div class="empty-state-title">尚未创建任何 MCP 客户端</div>
        <div class="empty-state-desc">
          请先在「客户端授权」页面新建令牌或完成 OAuth 授权，再返回此处为其单独授予第三方邮箱权限。
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          style="margin-top: 6px"
          @click="emit('navigate', 'clients')"
        >
          前往客户端授权
        </button>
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
                v-if="!hasLoaded && requestError"
                class="badge badge-warning"
              >
                离线未同步
              </span>
              <span
                v-else-if="hasActiveGrant(grantMap.get(client.id))"
                class="badge badge-success"
              >
                已授权 {{ grantMap.get(client.id)!.accounts.length }} 个外部账号
              </span>
              <span
                v-else-if="hasAnyGrantRecord(grantMap.get(client.id))"
                class="badge badge-warning"
              >
                授权不完整（未生效）
              </span>
              <span v-else class="badge">默认无授权</span>
            </div>

            <template v-if="hasAnyGrantRecord(grantMap.get(client.id))">
              <div class="grant-block">
                <span class="grant-label">权限：</span>
                <div class="client-tags">
                  <span
                    v-for="perm in grantMap.get(client.id)!.permissions"
                    :key="perm"
                    class="badge badge-accent"
                    :title="EXTERNAL_PERMISSION_MAP[perm]?.desc"
                  >
                    <span class="mono">{{ perm }}</span>
                    <span>{{ EXTERNAL_PERMISSION_MAP[perm]?.label || perm }}</span>
                  </span>
                  <span
                    v-if="grantMap.get(client.id)!.permissions.length === 0"
                    class="muted-text"
                  >
                    未选择权限
                  </span>
                </div>
              </div>

              <div class="grant-block">
                <span class="grant-label">账号：</span>
                <div class="client-tags">
                  <span
                    v-for="accId in grantMap.get(client.id)!.accounts"
                    :key="accId"
                    class="badge"
                    :class="accountMap.has(accId) ? '' : 'badge-warning'"
                    :title="
                      accountMap.has(accId)
                        ? `${accountMap.get(accId)!.email} (${accId})`
                        : '该外部账号当前离线或已被移除'
                    "
                  >
                    <span>{{ regionOfId(accId).label }}</span>
                    <span class="mono">
                      {{ accountMap.get(accId)?.email || accId }}
                    </span>
                    <span v-if="!accountMap.has(accId)" class="offline-tag">
                      离线/未列出
                    </span>
                  </span>
                  <span
                    v-if="grantMap.get(client.id)!.accounts.length === 0"
                    class="muted-text"
                  >
                    未选择账号
                  </span>
                </div>
              </div>
            </template>

            <div v-else class="client-empty-grant">
              {{
                !hasLoaded && requestError
                  ? '当前离线，暂无法读取该客户端的第三方邮箱授权状态，请先点击刷新重试。'
                  : '当前未向该客户端授予任何第三方邮箱访问权限。'
              }}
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
              :disabled="!hasLoaded"
              :title="
                !hasLoaded
                  ? '请先成功加载第三方邮箱授权列表后再编辑'
                  : '为该客户端配置第三方邮箱账号与权限'
              "
              @click="openEditGrant(client)"
            >
              <Pencil :size="13" />
              <span>
                {{
                  hasAnyGrantRecord(grantMap.get(client.id))
                    ? '编辑授权'
                    : '配置授权'
                }}
              </span>
            </button>
            <button
              v-if="hasAnyGrantRecord(grantMap.get(client.id))"
              type="button"
              class="btn btn-danger-ghost btn-sm"
              @click="openRevokeModal(client.id, client.name)"
            >
              <Trash2 :size="13" />
              <span>清空撤销</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Orphan Grants (if any grant belongs to a removed client) -->
    <section v-if="orphanGrants.length > 0" class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">
            <AlertTriangle :size="16" />
            <span>已删除客户端的残留授权</span>
          </h2>
          <p class="card-subtitle">
            以下客户端已不在当前 MCP 客户端列表中，可直接清空撤销其第三方邮箱授权
          </p>
        </div>
      </div>

      <div class="client-list">
        <div
          v-for="grant in orphanGrants"
          :key="grant.clientId"
          class="client-row"
        >
          <div class="client-main">
            <div class="client-title-line">
              <span class="client-name mono">{{ grant.clientId }}</span>
              <span class="badge badge-warning">客户端已不存在</span>
            </div>
            <div class="client-meta">
              <span>账号 {{ grant.accounts.length }} 个</span>
              <span class="meta-sep">·</span>
              <span>权限 {{ grant.permissions.join(', ') || '无' }}</span>
            </div>
          </div>
          <div class="client-actions">
            <button
              type="button"
              class="btn btn-danger-ghost btn-sm"
              @click="openRevokeModal(grant.clientId, grant.clientId)"
            >
              <Trash2 :size="13" />
              <span>清空撤销</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Edit Client External Grant Modal -->
    <BaseModal
      :open="editModal.open"
      title="配置第三方邮箱授权"
      :subtitle="
        editModal.client
          ? `${editModal.client.name}（${kindLabel(editModal.client.kind)}）`
          : ''
      "
      width="lg"
      :closable="!editModal.submitting && !editModal.revoking"
      @close="editModal.open = false"
    >
      <form
        id="external-grant-form"
        class="modal-form"
        @submit.prevent="submitEditGrant"
      >
        <div class="callout callout-info">
          <ShieldCheck :size="16" class="callout-icon" />
          <div>
            第三方邮箱授权默认关闭，仅对勾选的外部账号和权限生效，<strong>不支持直接发送与删除</strong>。提交审批的草稿需在国内或国外站点手动审批发出。
          </div>
        </div>

        <!-- Account picker -->
        <div class="field">
          <div class="selected-head">
            <label class="field-label">
              选择可访问的外部账号（已选 {{ editModal.accounts.length }} 个）
            </label>
            <div class="picker-tools">
              <button
                v-if="modalFilteredAccounts.length > 0"
                type="button"
                class="btn btn-ghost btn-sm"
                @click="selectAllVisibleAccounts"
              >
                全选当前
              </button>
              <button
                v-if="editModal.accounts.length > 0"
                type="button"
                class="btn btn-ghost btn-sm"
                @click="clearModalAccounts"
              >
                清空账号
              </button>
            </div>
          </div>

          <div v-if="accounts.length > 0" class="modal-filter-row">
            <input
              v-model="editModal.accountQuery"
              type="search"
              class="input input-compact modal-search"
              placeholder="筛选外部邮箱、名称或 ID..."
            />
            <div class="segmented">
              <button
                type="button"
                class="segmented-btn"
                :class="{ active: editModal.regionFilter === 'all' }"
                @click="editModal.regionFilter = 'all'"
              >
                全部
              </button>
              <button
                type="button"
                class="segmented-btn"
                :class="{ active: editModal.regionFilter === 'cn' }"
                @click="editModal.regionFilter = 'cn'"
              >
                国内
              </button>
              <button
                type="button"
                class="segmented-btn"
                :class="{ active: editModal.regionFilter === 'global' }"
                @click="editModal.regionFilter = 'global'"
              >
                国外
              </button>
            </div>
          </div>

          <div
            v-if="accounts.length === 0 && modalOfflineAccountIds.length === 0"
            class="callout"
          >
            {{
              errors.length > 0 || requestError
                ? '当前外部邮箱站点不可达，无法拉取在线账号列表；你仍可点击下方「清空撤销」移除已有授权，或稍后刷新重试。'
                : '暂无可选外部账号，请先在 damail.uov.me 或 dmails.uov.me 添加账号后再刷新。'
            }}
          </div>

          <div v-else class="account-picker">
            <!-- Keep offline/unlisted granted accounts visible so degraded refreshes never wipe them silently -->
            <label
              v-for="offId in modalOfflineAccountIds"
              :key="offId"
              class="account-check-row offline-row"
            >
              <input
                type="checkbox"
                :checked="editModal.accounts.includes(offId)"
                @change="toggleModalAccount(offId)"
              />
              <span class="badge" :class="regionOfId(offId).badgeClass">
                {{ regionOfId(offId).label }}
              </span>
              <span class="mono truncate">{{ offId }}</span>
              <span class="badge badge-warning">离线/未列出</span>
            </label>

            <label
              v-for="acc in modalFilteredAccounts"
              :key="acc.id"
              class="account-check-row"
            >
              <input
                type="checkbox"
                :checked="editModal.accounts.includes(acc.id)"
                @change="toggleModalAccount(acc.id)"
              />
              <span class="badge" :class="regionOfId(acc.id).badgeClass">
                {{ regionOfId(acc.id).label }}
              </span>
              <span class="mono truncate acc-email-col">{{ acc.email }}</span>
              <span v-if="acc.name" class="acc-name-col truncate">
                {{ acc.name }}
              </span>
              <span v-if="acc.unread > 0" class="badge badge-info num">
                未读 {{ acc.unread }}
              </span>
              <span class="mono acc-id-col">{{ acc.id }}</span>
            </label>

            <div
              v-if="
                accounts.length > 0 &&
                modalFilteredAccounts.length === 0 &&
                modalOfflineAccountIds.length === 0
              "
              class="picker-empty"
            >
              没有匹配的外部账号
            </div>
          </div>
        </div>

        <!-- Permissions picker -->
        <div class="field">
          <label class="field-label">外部邮箱权限（不含直接发送与删除）</label>
          <div class="perm-grid">
            <label
              v-for="item in EXTERNAL_PERMISSION_LIST"
              :key="item.key"
              class="perm-option"
              :class="{ checked: editModal.permissions.includes(item.key) }"
            >
              <input
                type="checkbox"
                :checked="editModal.permissions.includes(item.key)"
                @change="toggleModalPermission(item.key)"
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
          <span class="field-hint">
            为保障外部账号安全，MCP 客户端无法直接发出邮件或删除外部邮件/账号。
          </span>
        </div>

        <div v-if="modalSelectedOfflineIds.length > 0" class="callout callout-warning">
          <AlertTriangle :size="16" class="callout-icon" />
          <div>
            当前勾选了离线或未列出的外部账号（<span class="mono">{{ modalSelectedOfflineIds.join('、') }}</span>），保存时服务端会校验账号在线可用；请先取消勾选或等待对应站点恢复后再保存，也可点击「清空撤销」。
          </div>
        </div>

        <div v-if="modalHalfConfigured" class="callout callout-warning">
          <AlertTriangle :size="16" class="callout-icon" />
          <div>
            请同时选择至少一个外部账号和至少一项权限后再保存；如需完全移除该客户端的第三方邮箱权限，请点击左下角「清空撤销」。
          </div>
        </div>
      </form>

      <template #footer>
        <div class="modal-footer-split">
          <button
            type="button"
            class="btn btn-danger-ghost"
            :disabled="!modalCanClear || editModal.submitting || editModal.revoking"
            @click="clearAndRevokeInModal"
          >
            <Loader2 v-if="editModal.revoking" :size="14" class="spin" />
            <Trash2 v-else :size="14" />
            <span>{{ editModal.revoking ? '撤销中...' : '清空撤销' }}</span>
          </button>

          <div class="modal-footer-right">
            <button
              type="button"
              class="btn"
              :disabled="editModal.submitting || editModal.revoking"
              @click="editModal.open = false"
            >
              取消
            </button>
            <button
              type="submit"
              form="external-grant-form"
              class="btn btn-primary"
              :disabled="
                modalHalfConfigured || editModal.submitting || editModal.revoking
              "
            >
              <Loader2 v-if="editModal.submitting" :size="14" class="spin" />
              <span>
                {{
                  editModal.submitting
                    ? '保存中...'
                    : editModal.accounts.length === 0 &&
                        editModal.permissions.length === 0
                      ? '保存（撤销授权）'
                      : '保存授权'
                }}
              </span>
            </button>
          </div>
        </div>
      </template>
    </BaseModal>

    <!-- Revoke Confirmation Modal -->
    <BaseModal
      :open="revokeModal.open"
      title="清空并撤销第三方邮箱授权"
      width="sm"
      :closable="!revokeModal.submitting"
      @close="revokeModal.open = false"
    >
      <div class="callout callout-danger">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          确定要清空客户端 <strong>{{ revokeModal.clientName }}</strong> 的所有第三方邮箱账号与权限吗？撤销后该客户端将无法访问任何第三方外部邮箱（不影响原 Cloud Mail 授权）。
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
          <span>{{ revokeModal.submitting ? '撤销中...' : '确认清空撤销' }}</span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.external-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sync-stamp {
  font-size: 12px;
  color: var(--text-muted);
}

.portal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.portal-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.portal-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-primary);
  text-decoration: none;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    box-shadow 0.14s ease;
}

.portal-card:hover {
  text-decoration: none;
  border-color: var(--accent-border);
  background: var(--bg-hover);
  box-shadow: var(--shadow-xs);
}

.portal-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.portal-card-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.portal-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.portal-link-ico {
  color: var(--accent);
  flex-shrink: 0;
}

.portal-host {
  font-size: 12.5px;
  color: var(--accent);
  word-break: break-all;
}

.portal-desc {
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.banner-with-action {
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
}

.banner-text {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.banner-sub {
  font-size: 12px;
  opacity: 0.9;
}

.error-list {
  margin: 4px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
}

.kpi-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.kpi-slash {
  margin: 0 5px;
  font-weight: 400;
  color: var(--text-muted);
  font-size: 19px;
}

.accounts-toolbar {
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.email-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.email-copy-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--text-primary);
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  width: fit-content;
  max-width: 100%;
  word-break: break-all;
}

.email-copy-btn:hover {
  color: var(--accent);
}

.copy-ico {
  opacity: 0.45;
  flex-shrink: 0;
}

.email-copy-btn:hover .copy-ico {
  opacity: 1;
}

.email-tags {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.granted-clients-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.muted-text {
  color: var(--text-muted);
  font-size: 12.5px;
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
  gap: 8px;
  flex-wrap: wrap;
}

.client-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-word;
}

.grant-block {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex-wrap: wrap;
}

.grant-label {
  font-size: 12px;
  color: var(--text-muted);
  padding-top: 3px;
  flex-shrink: 0;
}

.client-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.offline-tag {
  font-size: 10.5px;
  opacity: 0.9;
}

.client-empty-grant {
  font-size: 12.5px;
  color: var(--text-muted);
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
  flex-shrink: 0;
  flex-wrap: wrap;
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.selected-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.picker-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.modal-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.input-compact {
  height: 32px;
  font-size: 12.5px;
}

.modal-search {
  flex: 1;
  min-width: 180px;
}

.account-picker {
  max-height: 220px;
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
  flex-wrap: wrap;
}

.account-check-row:hover {
  background: var(--bg-hover);
}

.account-check-row input[type='checkbox'] {
  accent-color: var(--accent);
  flex-shrink: 0;
  width: 15px;
  height: 15px;
}

.offline-row {
  background: var(--warning-soft);
}

.acc-email-col {
  color: var(--text-primary);
  max-width: 100%;
}

.acc-name-col {
  font-size: 12px;
  color: var(--text-secondary);
  max-width: 160px;
}

.acc-id-col {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--text-muted);
}

.picker-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-muted);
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

.modal-footer-split {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.modal-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

@media (max-width: 860px) {
  .portal-grid {
    grid-template-columns: 1fr;
  }

  .kpi-grid-3 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 780px) {
  .ext-accounts-table,
  .ext-accounts-table tbody {
    display: block;
  }

  .ext-accounts-table thead {
    display: none;
  }

  .ext-accounts-table tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 10px;
    padding: 14px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .ext-accounts-table tr:last-child {
    border-bottom: 0;
  }

  .ext-accounts-table td {
    padding: 0;
    border: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .ext-accounts-table td:first-child,
  .ext-accounts-table td:last-child {
    grid-column: 1 / -1;
  }

  .ext-accounts-table td[data-title]::before {
    content: attr(data-title);
    display: block;
    color: var(--text-muted);
    font-size: 12px;
    margin-bottom: 3px;
  }
}

@media (max-width: 540px) {
  .kpi-grid-3 {
    grid-template-columns: 1fr;
  }

  .sync-stamp {
    display: none;
  }

  .client-actions {
    width: 100%;
  }

  .client-actions .btn {
    flex: 1;
  }

  .acc-id-col {
    margin-left: 0;
  }
}
</style>
