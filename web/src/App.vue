<script setup lang="ts">
const gatewayHost = location.host
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AlertCircle,
  BookOpen,
  Braces,
  Check,
  FileCheck2,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Palette,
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
import { ACCENT_PRESETS, useTheme } from './composables/useTheme'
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
    items: [{ id: 'dashboard', label: '仪表盘', icon: LayoutDashboard }]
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

const { theme, accent, glass, toggleTheme, setAccent, setGlass } = useTheme()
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
const appearanceOpen = ref(false)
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
    endpoint: raw.endpoint || location.origin + '/mcp',
    portals: raw.portals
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
    appearanceOpen.value = false
    state.value = null
    bootMode.value = 'unauthenticated'
  }
}

function navigate(tab: NavTab) {
  activeTab.value = tab
  sidebarOpen.value = false
  appearanceOpen.value = false
  const nextHash = `#/${tab}`
  if (window.location.hash !== nextHash) {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}${nextHash}`
    )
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
  () => NAV_ITEMS.find((item) => item.id === activeTab.value) || NAV_ITEMS[0]!
)

const draftCount = computed(() =>
  state.value
    ? state.value.drafts.filter(
        (d) => d.status === 'draft' || d.status === 'pending'
      ).length
    : 0
)
</script>

<template>
  <ToastContainer />

  <!-- Initial loading -->
  <div v-if="bootMode === 'loading'" class="center-screen">
    <div class="loading-box">
      <BrandMark :size="44" />
      <div class="loading-bar" aria-hidden="true"><i /></div>
      <div class="loading-line">
        <span>正在连接 Mail Hub MCP...</span>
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
          <span>{{ theme === 'dark' ? '浅色模式' : '深色模式' }}</span>
        </button>
      </div>
    </div>
  </div>

  <!-- Authenticated Console (DaMail Floating Glass Shell) -->
  <div v-else-if="state" class="app-shell">
    <div
      class="sidebar-backdrop"
      :class="{ open: sidebarOpen }"
      @click="sidebarOpen = false"
    />

    <aside class="sidebar" :class="{ open: sidebarOpen }">
      <div class="sidebar-brand">
        <div class="brand-identity" role="button" tabindex="0" @click="navigate('dashboard')">
          <BrandMark :size="32" />
          <div class="truncate">
            <div class="brand-title">Mail Hub MCP</div>
            <div class="brand-sub mono">{{ gatewayHost }}</div>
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
          <span>{{ state.settings.enabled ? '网关运行中' : '网关已停用' }}</span>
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

      <!-- DaMail Appearance Popover -->
      <div v-if="appearanceOpen" class="appearance-popover">
        <div class="appearance-pop-head">
          <span>外观设置</span>
          <button
            type="button"
            class="btn btn-ghost btn-icon btn-sm"
            aria-label="关闭外观设置"
            @click="appearanceOpen = false"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="appearance-section">
          <span class="appearance-label">主题色</span>
          <div class="swatch-row">
            <button
              v-for="preset in ACCENT_PRESETS"
              :key="preset.key"
              type="button"
              class="accent-swatch"
              :class="{ on: accent === preset.color }"
              :style="{ '--swatch': preset.color }"
              :title="preset.label"
              :aria-label="preset.label"
              @click="setAccent(preset.color)"
            >
              <Check v-if="accent === preset.color" :size="12" />
            </button>
          </div>
        </div>

        <div class="appearance-row-switch">
          <span>毛玻璃效果</span>
          <button
            type="button"
            role="switch"
            class="switch"
            :aria-checked="glass"
            aria-label="毛玻璃效果"
            @click="setGlass(!glass)"
          />
        </div>
      </div>

      <div class="sidebar-footer">
        <div class="footer-row">
          <button
            type="button"
            class="nav-item footer-half"
            @click="toggleTheme"
          >
            <Sun v-if="theme === 'dark'" :size="15" />
            <Moon v-else :size="15" />
            <span class="nav-item-label truncate">
              {{ theme === 'dark' ? '浅色' : '深色' }}
            </span>
          </button>

          <button
            type="button"
            class="nav-item footer-half"
            :class="{ active: appearanceOpen }"
            @click="appearanceOpen = !appearanceOpen"
          >
            <Palette :size="15" />
            <span class="nav-item-label truncate">外观</span>
            <span
              class="accent-dot"
              :style="{ backgroundColor: accent }"
            />
          </button>
        </div>

        <button
          type="button"
          class="nav-item logout-btn"
          :disabled="loggingOut"
          @click="handleLogout"
        >
          <Loader2 v-if="loggingOut" :size="15" class="spin" />
          <LogOut v-else :size="15" />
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
            {{ formatShortTime(lastUpdatedAt) }}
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

      <div class="content-scroll">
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
          <KeysView
            v-else-if="activeTab === 'api'"
            :state="state"
            @refresh="loadState(true)"
            @unauthorized="handleUnauthorized"
          />
          <DraftsView
            v-else-if="activeTab === 'drafts'"
            :state="state"
            @refresh="loadState(true)"
            @unauthorized="handleUnauthorized"
          />
          <LogsView v-else-if="activeTab === 'logs'" :state="state" />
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
  </div>
</template>

<style scoped>
.center-screen {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: var(--bg-canvas);
}

.loading-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}

.loading-bar {
  width: 76px;
  height: 3px;
  border-radius: 3px;
  background: rgba(128, 140, 160, 0.24);
  overflow: hidden;
  position: relative;
}

.loading-bar i {
  display: block;
  width: 40%;
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
  animation: splash-bar 1.1s ease-in-out infinite;
}

@keyframes splash-bar {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(250%);
  }
}

.loading-line {
  color: var(--text-muted);
  font-size: 13px;
}

.error-card {
  width: 100%;
  max-width: 440px;
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: var(--shadow-md);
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

.brand-identity {
  cursor: pointer;
}

.status-label-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.footer-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
}

.footer-half {
  padding-inline: 9px;
}

.accent-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.appearance-popover {
  margin: 0 10px 6px;
  padding: 12px;
  border-radius: 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.appearance-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.appearance-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.appearance-label {
  font-size: 12px;
  color: var(--text-muted);
}

.swatch-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  justify-items: center;
}

.accent-swatch {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: none;
  padding: 0;
  background: var(--swatch);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: transform 0.14s ease;
}

.accent-swatch:hover {
  transform: scale(1.1);
}

.accent-swatch.on {
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 4px var(--swatch);
}

.appearance-row-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.sync-time {
  font-size: 12px;
  color: var(--text-muted);
}

.logout-btn:hover {
  color: var(--danger) !important;
}

.logout-btn:hover svg {
  color: var(--danger) !important;
}

@media (max-width: 600px) {
  .sync-time {
    display: none;
  }
}
</style>
