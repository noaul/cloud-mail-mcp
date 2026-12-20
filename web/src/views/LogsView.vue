<script setup lang="ts">
import { computed, ref } from 'vue'
import { CheckCircle2, ScrollText, Search, XCircle } from 'lucide-vue-next'
import type { AppState } from '../types'
import { formatDateTime, formatRelativeTime } from '../utils/format'

const props = defineProps<{
  state: AppState
}>()

const query = ref('')
const statusFilter = ref<'all' | 'ok' | 'fail'>('all')

const sortedLogs = computed(() =>
  [...props.state.logs].sort((a, b) => b.created - a.created)
)

const counts = computed(() => {
  let ok = 0
  let fail = 0
  for (const item of props.state.logs) {
    if (item.ok) ok += 1
    else fail += 1
  }
  return { all: props.state.logs.length, ok, fail }
})

const filteredLogs = computed(() => {
  const q = query.value.trim().toLowerCase()
  return sortedLogs.value.filter((item) => {
    if (statusFilter.value === 'ok' && !item.ok) return false
    if (statusFilter.value === 'fail' && item.ok) return false
    if (!q) return true
    return (
      (item.tool || '').toLowerCase().includes(q) ||
      (item.client || '').toLowerCase().includes(q)
    )
  })
})
</script>

<template>
  <div class="logs-view">
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="search-box">
          <Search :size="15" class="search-box-icon" />
          <input
            v-model="query"
            type="search"
            class="input"
            placeholder="搜索工具名称或客户端..."
          />
        </div>

        <div class="segmented" role="tablist" aria-label="执行结果筛选">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: statusFilter === 'all' }"
            @click="statusFilter = 'all'"
          >
            <span>全部</span>
            <span class="segmented-count">{{ counts.all }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: statusFilter === 'ok' }"
            @click="statusFilter = 'ok'"
          >
            <span>成功</span>
            <span class="segmented-count">{{ counts.ok }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: statusFilter === 'fail' }"
            @click="statusFilter = 'fail'"
          >
            <span>失败</span>
            <span class="segmented-count">{{ counts.fail }}</span>
          </button>
        </div>
      </div>

      <span class="badge num">共 {{ filteredLogs.length }} 条</span>
    </div>

    <div class="card">
      <div v-if="filteredLogs.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <ScrollText :size="18" />
        </div>
        <div class="empty-state-title">
          {{ state.logs.length === 0 ? '暂无调用日志' : '没有符合条件的日志' }}
        </div>
        <div class="empty-state-desc">
          {{
            state.logs.length === 0
              ? '客户端通过 MCP 协议发起工具调用后，记录会实时呈现在此。'
              : '请调整关键词或切换状态筛选条件。'
          }}
        </div>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>状态</th>
              <th>客户端</th>
              <th>调用工具</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(log, idx) in filteredLogs"
              :key="`${log.created}-${log.tool}-${log.client}-${idx}`"
            >
              <td class="num time-col">
                <div>{{ formatDateTime(log.created) }}</div>
                <div class="rel-time">{{ formatRelativeTime(log.created) }}</div>
              </td>
              <td>
                <span
                  class="badge"
                  :class="log.ok ? 'badge-success' : 'badge-danger'"
                >
                  <CheckCircle2 v-if="log.ok" :size="12" />
                  <XCircle v-else :size="12" />
                  <span>{{ log.ok ? '成功' : '失败' }}</span>
                </span>
              </td>
              <td>{{ log.client || '—' }}</td>
              <td>
                <code class="mono tool-tag">{{ log.tool }}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.logs-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.time-col {
  white-space: nowrap;
}

.rel-time {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

.tool-tag {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}
</style>
