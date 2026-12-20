<script setup lang="ts">
import { computed } from 'vue'
import {
  Activity,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  FileCheck2,
  Inbox,
  KeyRound,
  Send,
  ShieldAlert,
  ShieldCheck
} from 'lucide-vue-next'
import { ref } from 'vue'
import type { AppState, NavTab } from '../types'
import {
  copyToClipboard,
  findAccountEmail,
  formatDateTime,
  formatNumber,
  formatRelativeTime
} from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'navigate', tab: NavTab): void
}>()

const toast = useToast()
const copiedEndpoint = ref(false)

const endpointUrl = computed(
  () => props.state.endpoint || 'https://mails.uov.me/mcp'
)

const unsentDrafts = computed(() =>
  [...props.state.drafts]
    .filter((d) => d.status === 'draft' || d.status === 'pending')
    .sort((a, b) => b.created - a.created)
)

const recentLogs = computed(() =>
  [...props.state.logs]
    .sort((a, b) => b.created - a.created)
    .slice(0, 6)
)

const managedCount = computed(
  () => props.state.accounts.filter((a) => a.managed).length
)

const totalUnread = computed(() =>
  props.state.accounts.reduce((sum, a) => sum + (a.unread || 0), 0)
)

async function handleCopyEndpoint() {
  const ok = await copyToClipboard(endpointUrl.value)
  if (ok) {
    copiedEndpoint.value = true
    toast.success('已复制 MCP 端点地址')
    window.setTimeout(() => {
      copiedEndpoint.value = false
    }, 1800)
  } else {
    toast.error('复制失败，请手动选中复制')
  }
}
</script>

<template>
  <div class="dashboard">
    <!-- Service status banner -->
    <section class="card status-strip">
      <div class="status-strip-left">
        <div class="status-badges">
          <span
            class="badge"
            :class="state.settings.enabled ? 'badge-success' : 'badge-warning'"
          >
            <span
              class="status-dot"
              :class="state.settings.enabled ? 'on' : 'off'"
            />
            {{ state.settings.enabled ? 'MCP / API 服务已启用' : 'MCP / API 服务已停用' }}
          </span>
          <span
            class="badge"
            :class="state.settings.allowDelete ? 'badge-danger' : 'badge-info'"
          >
            <ShieldAlert v-if="state.settings.allowDelete" :size="12" />
            <ShieldCheck v-else :size="12" />
            {{ state.settings.allowDelete ? '全局删除：已开启' : '全局删除：默认关闭' }}
          </span>
        </div>
        <div class="endpoint-inline">
          <span class="endpoint-label">服务地址</span>
          <code class="mono endpoint-value">{{ endpointUrl }}</code>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            @click="handleCopyEndpoint"
          >
            <Check v-if="copiedEndpoint" :size="13" />
            <Copy v-else :size="13" />
            <span>{{ copiedEndpoint ? '已复制' : '复制' }}</span>
          </button>
        </div>
      </div>

      <div class="status-strip-actions">
        <button
          type="button"
          class="btn btn-sm"
          @click="emit('navigate', 'guide')"
        >
          <span>接入说明</span>
          <ArrowUpRight :size="13" />
        </button>
        <button
          type="button"
          class="btn btn-sm"
          @click="emit('navigate', 'settings')"
        >
          <span>策略设置</span>
        </button>
      </div>
    </section>

    <!-- KPI Cards -->
    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head">
          <span>今日工具调用</span>
          <Activity :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(state.stats.calls) }}</div>
        <div class="kpi-meta">
          最近记录 {{ formatNumber(state.logs.length) }} 条调用日志
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>邮箱与创建统计</span>
          <Inbox :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(state.accounts.length) }}</div>
        <div class="kpi-meta">
          MCP 托管 {{ formatNumber(managedCount) }} · 今日创建 {{ formatNumber(state.stats.created) }} · 未读 {{ formatNumber(totalUnread) }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>今日已发送</span>
          <Send :size="16" />
        </div>
        <div class="kpi-value">{{ formatNumber(state.stats.sent) }}</div>
        <div class="kpi-meta">
          发件限额 {{ formatNumber(state.settings.sendLimit) }} · 建箱限额 {{ formatNumber(state.settings.createLimit) }}
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head">
          <span>草稿 / 授权客户端</span>
          <KeyRound :size="16" />
        </div>
        <div class="kpi-value">
          <span :class="{ 'text-warning': unsentDrafts.length > 0 }">
            {{ formatNumber(unsentDrafts.length) }}
          </span>
          <span class="kpi-slash">/</span>
          <span>{{ formatNumber(state.clients.length) }}</span>
        </div>
        <div class="kpi-meta">
          {{ unsentDrafts.length > 0 ? '有未发送的草稿' : '暂无未发送草稿' }}
        </div>
      </div>
    </section>

    <!-- Main two-column overview -->
    <section class="grid-2">
      <!-- Saved drafts -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <FileCheck2 :size="16" />
              <span>未发送草稿</span>
            </h2>
            <p class="card-subtitle">仅显示保存后尚未发出的邮件</p>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            @click="emit('navigate', 'drafts')"
          >
            <span>查看全部</span>
            <ArrowUpRight :size="13" />
          </button>
        </div>

        <div v-if="unsentDrafts.length === 0" class="empty-state">
          <div class="empty-state-icon">
            <FileCheck2 :size="18" />
          </div>
          <div class="empty-state-title">暂无草稿</div>
          <div class="empty-state-desc">
            可通过客户端保存草稿，稍后再发送。
          </div>
        </div>

        <div v-else class="list-rows">
          <button
            v-for="draft in unsentDrafts.slice(0, 5)"
            :key="draft.id"
            type="button"
            class="list-row"
            @click="emit('navigate', 'drafts')"
          >
            <div class="list-row-main">
              <div class="list-row-title truncate">
                {{ draft.subject || '（无主题）' }}
              </div>
              <div class="list-row-meta truncate">
                <span>{{ findAccountEmail(state.accounts, draft.accountId) }}</span>
                <span>→</span>
                <span>{{ draft.to.join(', ') || '未填写收件人' }}</span>
              </div>
            </div>
            <div class="list-row-right">
              <span class="badge badge-warning">草稿</span>
              <span class="row-time num" :title="formatDateTime(draft.created)">
                {{ formatRelativeTime(draft.created) }}
              </span>
            </div>
          </button>
        </div>
      </div>

      <!-- Recent logs -->
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">
              <Clock :size="16" />
              <span>最近调用日志</span>
            </h2>
            <p class="card-subtitle">最近的工具调用和管理操作</p>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            @click="emit('navigate', 'logs')"
          >
            <span>查看日志</span>
            <ArrowUpRight :size="13" />
          </button>
        </div>

        <div v-if="recentLogs.length === 0" class="empty-state">
          <div class="empty-state-icon">
            <Activity :size="18" />
          </div>
          <div class="empty-state-title">暂无调用记录</div>
          <div class="empty-state-desc">
            当已授权客户端调用 MCP 或 REST API 后，执行结果会自动记录于此。
          </div>
        </div>

        <div v-else class="list-rows">
          <div
            v-for="(log, idx) in recentLogs"
            :key="`${log.created}-${log.tool}-${idx}`"
            class="list-row static"
          >
            <div class="list-row-main">
              <div class="list-row-title mono truncate">{{ log.tool }}</div>
              <div class="list-row-meta truncate">客户端：{{ log.client || '—' }}</div>
            </div>
            <div class="list-row-right">
              <span
                class="badge"
                :class="log.ok ? 'badge-success' : 'badge-danger'"
              >
                {{ log.ok ? '成功' : '失败' }}
              </span>
              <span class="row-time num" :title="formatDateTime(log.created)">
                {{ formatRelativeTime(log.created) }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Policy overview -->
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">当前运行参数概览</h2>
        <span class="badge">可用域名 {{ state.domains.length }} 个</span>
      </div>
      <div class="policy-grid">
        <div class="policy-item">
          <span class="policy-label">默认域名</span>
          <span class="policy-val mono">{{ state.settings.defaultDomain || '未配置' }}</span>
        </div>
        <div class="policy-item">
          <span class="policy-label">前缀总长度</span>
          <span class="policy-val num">{{ state.settings.randomLength }} 位</span>
        </div>
        <div class="policy-item">
          <span class="policy-label">创建邮箱限额</span>
          <span class="policy-val num">{{ formatNumber(state.settings.createLimit) }}</span>
        </div>
        <div class="policy-item">
          <span class="policy-label">发件限额</span>
          <span class="policy-val num">{{ formatNumber(state.settings.sendLimit) }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.dashboard {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.status-strip {
  padding: 15px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.status-strip-left {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}

.status-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.endpoint-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}

.endpoint-label {
  color: var(--text-muted);
  font-size: 12.5px;
}

.endpoint-value {
  color: var(--text-primary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 2px 8px;
  border-radius: 6px;
  word-break: break-all;
}

.status-strip-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.text-warning {
  color: var(--warning);
}

.kpi-slash {
  margin: 0 5px;
  font-weight: 400;
  color: var(--text-muted);
  font-size: 19px;
}

.list-rows {
  display: flex;
  flex-direction: column;
}

.list-row {
  width: 100%;
  border: none;
  border-bottom: 1px solid var(--border-subtle);
  background: transparent;
  padding: 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.list-row:last-child {
  border-bottom: none;
}

.list-row:not(.static):hover {
  background: var(--bg-subtle);
}

.list-row.static {
  cursor: default;
}

.list-row-main {
  min-width: 0;
  flex: 1;
}

.list-row-title {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-primary);
}

.list-row-meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
  display: flex;
  align-items: center;
  gap: 5px;
}

.list-row-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.row-time {
  font-size: 11.5px;
  color: var(--text-muted);
}

.policy-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.policy-item {
  padding: 15px 18px;
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.policy-item:last-child {
  border-right: none;
}

.policy-label {
  font-size: 12px;
  color: var(--text-muted);
}

.policy-val {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-all;
}

@media (max-width: 860px) {
  .policy-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .policy-item {
    border-bottom: 1px solid var(--border-subtle);
  }
  .policy-item:nth-child(2n) {
    border-right: none;
  }
  .policy-item:nth-last-child(-n + 2) {
    border-bottom: none;
  }
}
</style>
