<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AlertCircle,
  BookOpen,
  FileCheck2,
  Globe,
  Inbox,
  KeyRound,
  Braces,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  ScrollText,
  Settings as SettingsIcon,
  Sun,
  X
} from 'lucide-vue-next'
import BrandMark from './components/BrandMark.vue'
import ToastContainer from './components/ToastContainer.vue'
import LoginView from './views/LoginView.vue'
import DashboardView from './views/DashboardView.vue'
import InboxesView from './views/InboxesView.vue'
import ExternalView from './views/ExternalView.vue'
import ClientsView from './views/ClientsView.vue'
import DraftsView from './views/DraftsView.vue'
import LogsView from './views/LogsView.vue'
import SettingsView from './views/SettingsView.vue'
import KeysView from './views/KeysView.vue'
import GuideView from './views/GuideView.vue'
import { ApiError, fetchState, postLogout } from './api'
import { useTheme } from './composables/useTheme'
import { useToast } from './composables/useToast'
import type { AppState, NavTab } from './types'
import { formatShortTime } from './utils/format'

interface NavItemDef {
  id: NavTab
  label: string
  icon: typeof LayoutDashboard
}

interface NavGroupDef {
  title?: string
  items: NavItemDef[]
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    items: [
      { id: 'dashboard', label: '仪表盘', icon: LayoutDashboard }
    ]
  },
  {
    title: '邮箱管理',
    items: [
      { id: 'inboxes', label: '自建邮箱', icon: Inbox },
      { id: 'external', label: '第三方邮箱', icon: Globe },
      { id: 'drafts', label: '草稿与发件', icon: FileCheck2 }
    ]
  },
  {
    title: '授权与接入',
    items: [
      { id: 'clients', label: '客户端授权', icon: KeyRound },
      { id: 'api', label: 'API 密钥', icon: Braces },
      { id: 'guide', label: '接入说明', icon: BookOpen }
    ]
  },
  {
    title: '系统',
    items: [
      { id: 'logs', label: '调用日志', icon: ScrollText },
      { id: 'settings', label: '系统设置', icon: SettingsIcon }
    ]
  }
]

const NAV_ITEMS: NavItemDef[] = NAV_GROUPS.flatMap((g) => g.items)

const VALID_TABS = new Set<NavTab>(NAV_ITEMS.map((i) => i.id))

function readTabFromHash(): NavTab {
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as NavTab
  return VALID_TABS.has(raw) ? raw : 'dashboard'
}

const { theme, toggleTheme } = useTheme()
const toast = useToast()

type BootMode = 'loading' | 'unauthenticated' | 'error' | 'ready'

const bootMode = ref<BootMode>('loading')
const loadError = ref('')
const state = ref<AppState | null>(null)
const activeTab = ref<NavTab>(readTabFromHash())
const refreshing = ref(false)
const loggingOut = ref(false)
const lastUpdatedAt = ref<number | null>(null)
const sidebarOpen = ref(false)
const refreshTick = ref(0)

function normalizeState(raw: AppState): AppState {
  return {
    settings: {
      enabled: Boolean(raw.settings?.enabled),
      allowDelete: Boolean(raw.settings?.allowDelete),
      defaultDomain: raw.settings?.defaultDomain ?? '',
      randomLength: Number(raw.settings?.randomLength ?? 10),
      pattern: raw.settings?.pattern ?? 'mixed',
      startsWith: raw.settings?.startsWith ?? '',
      createLimit: Number(raw.settings?.createLimit ?? 0),
      sendLimit: Number(raw.settings?.sendLimit ?? 0)
    },
    domains: Array.isArray(raw.domains) ? raw.domains : [],
    accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
    keys: Array.isArray(raw.keys) ? raw.keys : [],
    clients: Array.isArray(raw.clients) ? raw.clients : [],
    drafts: Array.isArray(raw.drafts) ? raw.drafts : [],
    logs: Array.isArray(raw.logs) ? raw.logs : [],
    stats: {
      calls: Number(raw.stats?.calls ?? 0),
      created: Number(raw.stats?.created ?? 0),
      sent: Number(raw.stats?.sent ?? 0)
    },
    endpoint: raw.endpoint || 'https://mails.uov.me/mcp'
  }
}

async function loadState(silent = false) {
  if (!silent && bootMode.value !== 'ready') {
    bootMode.value = 'loading'
  }
  refreshing.value = true
  loadError.value = ''

  try {
    const data = await fetchState()
    state.value = normalizeState(data)
    lastUpdatedAt.value = Date.now()
    refreshTick.value += 1
    bootMode.value = 'ready'
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state.value = null
      bootMode.value = 'unauthenticated'
      return
    }
    const msg =
      err instanceof ApiError ? err.message : '加载管理后台状态失败'
    if (bootMode.value === 'ready') {
      toast.error(msg)
    } else {
      loadError.value = msg
      bootMode.value = 'error'
    }
  } finally {
    refreshing.value = false
  }
}

function handleUnauthorized() {
  state.value = null
  bootMode.value = 'unauthenticated'
  toast.warning('会话已过期，请重新登录')
}

async function handleLogout() {
  loggingOut.value = true
  try {
    await postLogout()
    toast.success('已退出管理员会话')
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) {
      toast.error(err instanceof ApiError ? err.message : '退出登录失败')
    }
  } finally {
    loggingOut.value = false
    sidebarOpen.value = false
    state.value = null
    bootMode.value = 'unauthenticated'
  }
}

function navigate(tab: NavTab) {
  activeTab.value = tab
  sidebarOpen.value = false
  const nextHash = `#/${tab}`
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`)
  }
}

function onHashChange() {
  activeTab.value = readTabFromHash()
}

onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  loadState()
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
})

const currentNav = computed(
  () => NAV_ITEMS.find((item) => item.id === activeTab.value) || NAV_ITEMS[0]
)

const draftCount = computed(() =>
  state.value
    ? state.value.drafts.filter((d) => d.status === 'draft' || d.status === 'pending').length
    : 0
)
</script>

<template>
  <ToastContainer />

  <!-- Initial loading -->
  <div v-if="bootMode === 'loading'" class="center-screen">
    <div class="loading-box">
      <BrandMark :size="36" />
      <div class="loading-line">
        <Loader2 :size="16" class="spin" />
        <span>正在连接 Mail Hub MCP 控制台...</span>
      </div>
    </div>
  </div>

  <!-- 401 Admin Login -->
  <LoginView
    v-else-if="bootMode === 'unauthenticated'"
    @authenticated="loadState(false)"
  />

  <!-- Fatal load error (non-401) -->
  <div v-else-if="bootMode === 'error'" class="center-screen">
    <div class="card error-card">
      <div class="error-card-head">
        <AlertCircle :size="20" class="error-icon" />
        <h2>无法加载控制台数据</h2>
      </div>
      <p class="error-card-msg">{{ loadError }}</p>
      <div class="error-card-actions">
        <button type="button" class="btn btn-primary" @click="loadState(false)">
          <RefreshCw :size="14" />
          <span>重试加载</span>
        </button>
        <button type="button" class="btn" @click="toggleTheme">
          <Sun v-if="theme === 'dark'" :size="14" />
          <Moon v-else :size="14" />
          <span>{{ theme === 'dark' ? '浅色主题' : '深色主题' }}</span>
        </button>
      </div>
    </div>
  </div>

  <!-- Authenticated Console -->
  <div v-else-if="state" class="app-shell">
    <div
      class="sidebar-backdrop"
      :class="{ open: sidebarOpen }"
      @click="sidebarOpen = false"
    />

    <aside class="sidebar" :class="{ open: sidebarOpen }">
      <div class="sidebar-brand">
        <div class="brand-identity">
          <BrandMark :size="30" />
          <div class="truncate">
            <div class="brand-title">Mail Hub MCP</div>
            <div class="brand-sub mono">mails.uov.me</div>
          </div>
        </div>
        <button
          type="button"
          class="btn btn-ghost btn-icon btn-sm mobile-menu-btn"
          aria-label="关闭侧栏"
          @click="sidebarOpen = false"
        >
          <X :size="16" />
        </button>
      </div>

      <div class="sidebar-status">
        <span class="status-label-wrap">
          <span
            class="status-dot"
            :class="state.settings.enabled ? 'on' : 'off'"
          />
          <span>{{ state.settings.enabled ? 'MCP / API 运行中' : 'MCP / API 已停用' }}</span>
        </span>
      </div>

      <nav class="sidebar-nav" aria-label="后台导航">
        <div
          v-for="(group, gIdx) in NAV_GROUPS"
          :key="group.title || `g-${gIdx}`"
          class="nav-group"
        >
          <div v-if="group.title" class="nav-group-title">
            {{ group.title }}
          </div>
          <button
            v-for="item in group.items"
            :key="item.id"
            type="button"
            class="nav-item"
            :class="{ active: activeTab === item.id }"
            @click="navigate(item.id)"
          >
            <component :is="item.icon" :size="16" />
            <span class="nav-item-label truncate">{{ item.label }}</span>
            <span
              v-if="item.id === 'drafts' && draftCount > 0"
              class="nav-badge"
            >
              {{ draftCount }}
            </span>
          </button>
        </div>
      </nav>

      <div class="sidebar-footer">
        <button type="button" class="nav-item" @click="toggleTheme">
          <Sun v-if="theme === 'dark'" :size="16" />
          <Moon v-else :size="16" />
          <span class="nav-item-label">
            {{ theme === 'dark' ? '切换浅色主题' : '切换深色主题' }}
          </span>
        </button>
        <button
          type="button"
          class="nav-item logout-btn"
          :disabled="loggingOut"
          @click="handleLogout"
        >
          <Loader2 v-if="loggingOut" :size="16" class="spin" />
          <LogOut v-else :size="16" />
          <span class="nav-item-label">
            {{ loggingOut ? '正在退出...' : '退出登录' }}
          </span>
        </button>
      </div>
    </aside>

    <div class="main-column">
      <header class="topbar">
        <div class="topbar-left">
          <button
            type="button"
            class="btn btn-ghost btn-icon btn-sm mobile-menu-btn"
            aria-label="打开导航菜单"
            @click="sidebarOpen = true"
          >
            <Menu :size="18" />
          </button>
          <h1 class="topbar-title truncate">{{ currentNav.label }}</h1>
        </div>

        <div class="topbar-right">
          <span v-if="lastUpdatedAt" class="sync-time num">
            同步于 {{ formatShortTime(lastUpdatedAt) }}
          </span>
          <button
            type="button"
            class="btn btn-sm"
            :disabled="refreshing"
            @click="loadState(true)"
          >
            <RefreshCw :size="13" :class="{ spin: refreshing }" />
            <span>刷新</span>
          </button>
        </div>
      </header>

      <main class="content-container">
        <DashboardView
          v-if="activeTab === 'dashboard'"
          :state="state"
          @navigate="navigate"
        />
        <InboxesView
          v-else-if="activeTab === 'inboxes'"
          :state="state"
          @refresh="loadState(true)"
          @unauthorized="handleUnauthorized"
        />
        <ExternalView
          v-else-if="activeTab === 'external'"
          :state="state"
          :refresh-tick="refreshTick"
          @navigate="navigate"
          @unauthorized="handleUnauthorized"
        />
        <ClientsView
          v-else-if="activeTab === 'clients'"
          :state="state"
          :refresh-tick="refreshTick"
          @refresh="loadState(true)"
          @unauthorized="handleUnauthorized"
        />
        <KeysView v-else-if="activeTab === 'api'" :state="state"
          @refresh="loadState(true)" @unauthorized="handleUnauthorized" />
        <DraftsView
          v-else-if="activeTab === 'drafts'"
          :state="state"
          @refresh="loadState(true)"
          @unauthorized="handleUnauthorized"
        />
        <LogsView
          v-else-if="activeTab === 'logs'"
          :state="state"
        />
        <SettingsView
          v-else-if="activeTab === 'settings'"
          :state="state"
          @refresh="loadState(true)"
          @unauthorized="handleUnauthorized"
        />
        <GuideView
          v-else
          :state="state"
          @navigate="navigate"
          @unauthorized="handleUnauthorized"
        />
      </main>
    </div>
  </div>
</template>

<style scoped>
.center-screen {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
}

.loading-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}

.loading-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 13.5px;
}

.error-card {
  width: 100%;
  max-width: 440px;
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.error-card-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.error-card-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.error-icon {
  color: var(--danger);
}

.error-card-msg {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-secondary);
}

.error-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.status-label-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.sync-time {
  font-size: 12px;
  color: var(--text-muted);
}

.logout-btn:hover {
  color: var(--danger);
}

@media (max-width: 600px) {
  .sync-time {
    display: none;
  }
}
</style>
