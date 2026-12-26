<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  WifiOff
} from 'lucide-vue-next'
import {
  EXTERNAL_PERMISSION_LIST,
  type AppState,
  type Client,
  type ExternalAccount,
  type ExternalGrant,
  type ExternalListResponse,
  type NavTab
} from '../types'
import { ApiError, postExternalList } from '../api'
import {
  copyToClipboard,
  formatNumber,
  formatShortTime
} from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
  refreshTick?: number
}>()

const emit = defineEmits<{
  (e: 'navigate', tab: NavTab): void
  (e: 'unauthorized'): void
}>()

const toast = useToast()

import { serviceSites } from '../../../src/sites'
const fallbackPortals = serviceSites(location.hostname.split('.').slice(1).join('.'))
const PORTALS = computed(() => [
  {
    key: 'cn',
    region: '国内',
    name: '国内邮箱后台',
    url: props.state.portals?.cn || fallbackPortals.cn,
    desc: '接入 QQ / Foxmail / 163，审批待发草稿',
    badgeClass: 'badge-info'
  },
  {
    key: 'global',
    region: '国外',
    name: '国外邮箱后台',
    url: props.state.portals?.global || fallbackPortals.global,
    desc: '接入 Gmail / Outlook，审批待发草稿',
    badgeClass: 'badge-accent'
  }
] as const)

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
    label: prefix ? prefix.toUpperCase() : '第三方',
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
        toast.warning('已刷新，部分外部站点离线')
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
      err instanceof ApiError ? err.message : '无法获取第三方邮箱数据'
    requestError.value = msg
    if (manual) toast.error(msg)
  } finally {
    if (seq === requestSeq) loading.value = false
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
  requestSeq += 1
})

const grantMap = computed(() => {
  const map = new Map<string, ExternalGrant>()
  for (const g of grants.value) map.set(g.clientId, g)
  return map
})

const sortedClients = computed(() =>
  [...props.state.clients].sort((a, b) => b.created - a.created)
)

function hasActiveGrant(grant?: ExternalGrant | null): boolean {
  return Boolean(
    grant && grant.accounts.length > 0 && grant.permissions.length > 0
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
    if (
      regionFilter.value !== 'all' &&
      regionOfId(acc.id).key !== regionFilter.value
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
    return { label: '加载中', tone: 'badge-info', icon: 'loading' as const }
  }
  if (requestError.value) {
    return { label: '离线', tone: 'badge-danger', icon: 'offline' as const }
  }
  if (hasLoaded.value && !configured.value) {
    return { label: '未配置', tone: 'badge-warning', icon: 'warn' as const }
  }
  if (errors.value.length > 0) {
    return { label: '部分离线', tone: 'badge-warning', icon: 'warn' as const }
  }
  if (hasLoaded.value) {
    return { label: '已连接', tone: 'badge-success', icon: 'ok' as const }
  }
  return { label: '待同步', tone: '', icon: 'warn' as const }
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
</script>

<template>
  <div class="external-view">
    <!-- Portals & Status -->
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">
          <Globe :size="16" />
          <span>外部邮箱站点</span>
        </h2>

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
            {{ formatShortTime(lastUpdatedAt) }}
          </span>

          <button
            type="button"
            class="btn btn-sm"
            :disabled="loading"
            @click="loadExternal(true)"
          >
            <RefreshCw :size="13" :class="{ spin: loading }" />
            <span>刷新</span>
          </button>

          <button
            type="button"
            class="btn btn-primary btn-sm"
            @click="emit('navigate', 'clients')"
          >
            <KeyRound :size="13" />
            <span>客户端授权</span>
            <ArrowUpRight :size="13" />
          </button>
        </div>
      </div>

      <div class="card-body">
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
      </div>
    </section>

    <!-- Error / Degraded Notices -->
    <div v-if="requestError" class="callout callout-danger banner-with-action">
      <WifiOff :size="17" class="callout-icon" />
      <div class="banner-text">
        <strong>第三方邮箱服务暂不可达</strong>
        <div>{{ requestError }}</div>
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

    <div
      v-if="errors.length > 0"
      class="callout callout-warning banner-with-action"
    >
      <AlertTriangle :size="17" class="callout-icon" />
      <div class="banner-text">
        <strong>部分外部站点连接异常</strong>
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
        <span>重试</span>
      </button>
    </div>

    <div v-if="hasLoaded && !configured" class="callout callout-warning">
      <AlertTriangle :size="17" class="callout-icon" />
      <div>尚未配置外部邮箱服务密钥。</div>
    </div>

    <!-- Summary KPIs -->
    <section class="kpi-grid-3">
      <div class="kpi-card">
        <div class="kpi-head">
          <span>外部邮箱</span>
          <Mail :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(accounts.length) }}</div>
        <div class="kpi-meta">
          国内 {{ formatNumber(regionCounts.cn) }} · 国外 {{ formatNumber(regionCounts.global) }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>未读邮件</span>
          <Globe :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(totalUnread) }}</div>
        <div class="kpi-meta">
          {{
            unreadAccountCount > 0
              ? `${formatNumber(unreadAccountCount)} 个账号有未读`
              : '暂无未读'
          }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>已授权客户端</span>
          <KeyRound :size="16" />
        </div>
        <div class="kpi-value">
          <span>{{ formatNumber(authorizedClientCount) }}</span>
          <span class="kpi-slash">/</span>
          <span>{{ formatNumber(sortedClients.length) }}</span>
        </div>
        <div class="kpi-meta">
          <button
            type="button"
            class="link-btn"
            @click="emit('navigate', 'clients')"
          >
            前往客户端授权配置 →
          </button>
        </div>
      </div>
    </section>

    <!-- External Accounts Table -->
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">
          <Mail :size="16" />
          <span>已接入账号</span>
        </h2>
        <span class="badge num">{{ filteredAccounts.length }} / {{ accounts.length }}</span>
      </div>

      <div v-if="accounts.length > 0" class="accounts-toolbar">
        <div class="search-box">
          <Search :size="15" class="search-box-icon" />
          <input
            v-model="accountQuery"
            type="search"
            class="input"
            placeholder="搜索邮箱地址、名称或 ID..."
          />
        </div>

        <div class="segmented" role="tablist" aria-label="区域筛选">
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

      <div v-if="loading && !hasLoaded" class="empty-state">
        <div class="empty-state-icon">
          <Loader2 :size="18" class="spin" />
        </div>
        <div class="empty-state-title">正在同步外部邮箱...</div>
      </div>

      <div v-else-if="!hasLoaded && requestError" class="empty-state">
        <div class="empty-state-icon">
          <WifiOff :size="18" />
        </div>
        <div class="empty-state-title">暂无法读取外部邮箱</div>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          @click="loadExternal(true)"
        >
          <RefreshCw :size="13" />
          <span>重试</span>
        </button>
      </div>

      <div v-else-if="filteredAccounts.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <Mail :size="18" />
        </div>
        <div class="empty-state-title">
          {{ accounts.length === 0 ? '暂无外部邮箱账号' : '没有匹配的账号' }}
        </div>
        <button
          v-if="accounts.length > 0"
          type="button"
          class="btn btn-sm"
          @click="resetAccountFilters"
        >
          重置筛选
        </button>
      </div>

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

.portal-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.portal-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 13px 15px;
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
  font-size: 12px;
  color: var(--text-muted);
}

.banner-with-action {
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
}

.banner-text {
  flex: 1;
  min-width: 200px;
  display: flex;
  flex-direction: column;
  gap: 4px;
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

.link-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.link-btn:hover {
  text-decoration: underline;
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
}

@media (max-width: 820px) {
  .portal-grid,
  .kpi-grid-3 {
    grid-template-columns: 1fr;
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
    gap: 8px;
    padding: 14px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .ext-accounts-table tr:last-child {
    border-bottom: none;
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
    margin-bottom: 2px;
  }
}
</style>
