<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Loader2,
  Paperclip,
  Send,
  XCircle
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import {
  DRAFT_STATUS_META,
  type AppState,
  type Draft,
  type DraftStatus
} from '../types'
import { ApiError, postDecision } from '../api'
import {
  findAccountEmail,
  formatDateTime,
  formatRelativeTime
} from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'refresh'): Promise<void>
  (e: 'unauthorized'): void
}>()

const toast = useToast()

type FilterStatus = 'all' | DraftStatus
const statusFilter = ref<FilterStatus>('all')
const selectedId = ref<string | null>(null)

const sortedDrafts = computed(() =>
  [...props.state.drafts].sort((a, b) => {
    if (a.status === 'pending' && b.status !== 'pending') return -1
    if (b.status === 'pending' && a.status !== 'pending') return 1
    return b.created - a.created
  })
)

const filteredDrafts = computed(() => {
  if (statusFilter.value === 'all') return sortedDrafts.value
  return sortedDrafts.value.filter((d) => d.status === statusFilter.value)
})

const statusCounts = computed(() => {
  const map: Record<FilterStatus, number> = {
    all: props.state.drafts.length,
    pending: 0,
    draft: 0,
    sending: 0,
    sent: 0,
    rejected: 0,
    unknown: 0
  }
  for (const d of props.state.drafts) {
    if (d.status in map) {
      map[d.status] += 1
    } else {
      map.unknown += 1
    }
  }
  return map
})

const filterTabs = computed<{ key: FilterStatus; label: string }[]>(() => {
  const tabs: { key: FilterStatus; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'pending', label: '待审批' },
    { key: 'draft', label: '草稿' },
    { key: 'sending', label: '发送中' },
    { key: 'sent', label: '已发送' },
    { key: 'rejected', label: '已拒绝' }
  ]
  if (statusCounts.value.unknown > 0) {
    tabs.push({ key: 'unknown', label: '未知' })
  }
  return tabs
})

watch(
  filteredDrafts,
  (list) => {
    if (list.length === 0) {
      selectedId.value = null
      return
    }
    if (!selectedId.value || !list.some((d) => d.id === selectedId.value)) {
      selectedId.value = list[0].id
    }
  },
  { immediate: true }
)

const activeDraft = computed<Draft | null>(() => {
  if (!selectedId.value) return null
  return filteredDrafts.value.find((d) => d.id === selectedId.value) || null
})

function statusMeta(status: DraftStatus) {
  return DRAFT_STATUS_META[status] || DRAFT_STATUS_META.unknown
}

function badgeClass(status: DraftStatus): string {
  const tone = statusMeta(status).tone
  if (tone === 'warning') return 'badge-warning'
  if (tone === 'success') return 'badge-success'
  if (tone === 'danger') return 'badge-danger'
  if (tone === 'info') return 'badge-info'
  return ''
}

// Confirmation modal for approve / reject / submit
const decisionModal = reactive<{
  open: boolean
  draft: Draft | null
  action: 'approve' | 'reject' | 'submit'
  confirmedHumanCheck: boolean
  submitting: boolean
}>({
  open: false,
  draft: null,
  action: 'approve',
  confirmedHumanCheck: false,
  submitting: false
})

function openDecisionModal(draft: Draft, action: 'approve' | 'reject' | 'submit') {
  decisionModal.draft = draft
  decisionModal.action = action
  decisionModal.confirmedHumanCheck = false
  decisionModal.open = true
}

const decisionTitle = computed(() => {
  if (decisionModal.action === 'approve') return '人工确认并发送邮件'
  if (decisionModal.action === 'reject') return '确认拒绝该发件请求'
  return '提交草稿进入审批'
})

const canConfirmDecision = computed(() => {
  if (decisionModal.submitting) return false
  if (decisionModal.action === 'approve') {
    return decisionModal.confirmedHumanCheck
  }
  return true
})

async function submitDecision() {
  if (!decisionModal.draft || !canConfirmDecision.value) return
  decisionModal.submitting = true
  try {
    await postDecision({
      id: decisionModal.draft.id,
      action: decisionModal.action
    })
    const actionText =
      decisionModal.action === 'approve'
        ? '已批准并触发发送'
        : decisionModal.action === 'reject'
          ? '已拒绝该发件请求'
          : '草稿已提交审批'
    decisionModal.open = false
    toast.success(actionText)
    await emit('refresh')
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        emit('unauthorized')
        return
      }
      toast.error(err.message)
    } else {
      toast.error('处理审批操作失败')
    }
  } finally {
    decisionModal.submitting = false
  }
}
</script>

<template>
  <div class="drafts-view">
    <div class="toolbar">
      <div class="segmented" role="tablist" aria-label="发件状态筛选">
        <button
          v-for="tab in filterTabs"
          :key="tab.key"
          type="button"
          class="segmented-btn"
          :class="{ active: statusFilter === tab.key }"
          @click="statusFilter = tab.key"
        >
          <span>{{ tab.label }}</span>
          <span class="segmented-count">{{ statusCounts[tab.key] }}</span>
        </button>
      </div>
    </div>

    <div v-if="filteredDrafts.length === 0" class="card">
      <div class="empty-state">
        <div class="empty-state-icon">
          <FileCheck2 :size="18" />
        </div>
        <div class="empty-state-title">
          {{ state.drafts.length === 0 ? '暂无草稿或发件审批' : '当前状态下无记录' }}
        </div>
        <div class="empty-state-desc">
          所有由 MCP 客户端创建的发件草稿与待审批外发邮件都将在此集中核验。
        </div>
      </div>
    </div>

    <div v-else class="drafts-split">
      <!-- Left list -->
      <div class="card drafts-list-pane">
        <div class="pane-head">
          <span>列表（{{ filteredDrafts.length }}）</span>
        </div>
        <div class="draft-items">
          <button
            v-for="draft in filteredDrafts"
            :key="draft.id"
            type="button"
            class="draft-item"
            :class="{ active: activeDraft?.id === draft.id }"
            @click="selectedId = draft.id"
          >
            <div class="draft-item-top">
              <span class="badge" :class="badgeClass(draft.status)">
                {{ statusMeta(draft.status).label }}
              </span>
              <span class="draft-item-time num" :title="formatDateTime(draft.created)">
                {{ formatRelativeTime(draft.created) }}
              </span>
            </div>
            <div class="draft-item-subject truncate">
              {{ draft.subject || '（无主题）' }}
            </div>
            <div class="draft-item-to truncate">
              收件人：{{ draft.to.join(', ') || '未填写' }}
            </div>
            <div class="draft-item-foot">
              <span class="mono truncate">
                {{ findAccountEmail(state.accounts, draft.accountId) }}
              </span>
              <span
                v-if="draft.attachments && draft.attachments.length > 0"
                class="attach-pill"
              >
                <Paperclip :size="11" />
                {{ draft.attachments.length }}
              </span>
            </div>
          </button>
        </div>
      </div>

      <!-- Right full inspector -->
      <div v-if="activeDraft" class="card draft-detail-pane">
        <div class="detail-header">
          <div class="detail-title-wrap">
            <div class="detail-badges">
              <span class="badge" :class="badgeClass(activeDraft.status)">
                {{ statusMeta(activeDraft.status).label }}
              </span>
              <span class="mono detail-id">ID: {{ activeDraft.id }}</span>
            </div>
            <h2 class="detail-subject">
              {{ activeDraft.subject || '（无主题）' }}
            </h2>
          </div>

          <div
            v-if="activeDraft.status === 'pending' || activeDraft.status === 'draft'"
            class="detail-actions"
          >
            <button
              v-if="activeDraft.status === 'draft'"
              type="button"
              class="btn"
              @click="openDecisionModal(activeDraft, 'submit')"
            >
              <Send :size="14" />
              <span>提交审批</span>
            </button>
            <button
              type="button"
              class="btn btn-primary"
              @click="openDecisionModal(activeDraft, 'approve')"
            >
              <CheckCircle2 :size="14" />
              <span>批准并发送</span>
            </button>
            <button
              type="button"
              class="btn btn-danger-ghost"
              @click="openDecisionModal(activeDraft, 'reject')"
            >
              <XCircle :size="14" />
              <span>拒绝</span>
            </button>
          </div>
        </div>

        <div class="detail-meta-grid">
          <div class="meta-row">
            <span class="meta-key">发件邮箱</span>
            <span class="meta-val mono">
              {{ findAccountEmail(state.accounts, activeDraft.accountId) }}
            </span>
          </div>
          <div class="meta-row">
            <span class="meta-key">收件人</span>
            <div class="recipient-chips">
              <span
                v-for="(addr, idx) in activeDraft.to"
                :key="`${addr}-${idx}`"
                class="badge mono"
              >
                {{ addr }}
              </span>
              <span v-if="activeDraft.to.length === 0" class="muted-text">
                未填写收件人
              </span>
            </div>
          </div>
          <div class="meta-row">
            <span class="meta-key">创建时间</span>
            <span class="meta-val num">{{ formatDateTime(activeDraft.created) }}</span>
          </div>
          <div
            v-if="activeDraft.attachments && activeDraft.attachments.length > 0"
            class="meta-row"
          >
            <span class="meta-key">附件（{{ activeDraft.attachments.length }}）</span>
            <div class="recipient-chips">
              <span
                v-for="(att, idx) in activeDraft.attachments"
                :key="`${att.name}-${idx}`"
                class="badge badge-info"
              >
                <Paperclip :size="11" />
                <span>{{ att.name }}</span>
              </span>
            </div>
          </div>
        </div>

        <div class="detail-body-section">
          <div class="body-section-label">邮件完整正文</div>
          <div class="mail-body-box">{{ activeDraft.text || '（正文为空）' }}</div>
        </div>
      </div>
    </div>

    <!-- Human Confirmation Modal -->
    <BaseModal
      :open="decisionModal.open"
      :title="decisionTitle"
      width="md"
      @close="decisionModal.open = false"
    >
      <template v-if="decisionModal.draft">
        <div
          v-if="decisionModal.action === 'approve'"
          class="callout callout-warning"
        >
          <AlertTriangle :size="17" class="callout-icon" />
          <div>
            批准后将立即通过对应邮箱发出邮件，发出后无法撤回。请在发送前再次确认发件人、收件人与完整正文。
          </div>
        </div>

        <div
          v-else-if="decisionModal.action === 'reject'"
          class="callout callout-danger"
        >
          <AlertTriangle :size="17" class="callout-icon" />
          <div>
            拒绝后该发件请求将被标记为「已拒绝」，不会向外发送邮件。
          </div>
        </div>

        <div v-else class="callout callout-info">
          <Send :size="16" class="callout-icon" />
          <div>
            将该草稿状态流转为「待审批」，提交后可由管理员复核并批准发送。
          </div>
        </div>

        <div class="confirm-summary">
          <div class="summary-line">
            <span class="summary-key">发件邮箱</span>
            <span class="mono">
              {{ findAccountEmail(state.accounts, decisionModal.draft.accountId) }}
            </span>
          </div>
          <div class="summary-line">
            <span class="summary-key">收件人</span>
            <span class="mono">{{ decisionModal.draft.to.join(', ') || '—' }}</span>
          </div>
          <div class="summary-line">
            <span class="summary-key">主题</span>
            <span>{{ decisionModal.draft.subject || '（无主题）' }}</span>
          </div>
          <div
            v-if="decisionModal.draft.attachments?.length"
            class="summary-line"
          >
            <span class="summary-key">附件</span>
            <span>
              {{ decisionModal.draft.attachments.map((a) => a.name).join('、') }}
            </span>
          </div>
        </div>

        <div v-if="decisionModal.action === 'approve'" class="confirm-body-preview">
          <div class="preview-caption">完整正文复核</div>
          <div class="preview-scroll">{{ decisionModal.draft.text || '（正文为空）' }}</div>
        </div>

        <label
          v-if="decisionModal.action === 'approve'"
          class="human-check-box"
        >
          <input
            v-model="decisionModal.confirmedHumanCheck"
            type="checkbox"
          />
          <span>我已人工核对收件人、附件与完整正文内容，确认立即发送</span>
        </label>
      </template>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="decisionModal.submitting"
          @click="decisionModal.open = false"
        >
          取消
        </button>
        <button
          type="button"
          class="btn"
          :class="
            decisionModal.action === 'reject'
              ? 'btn-danger'
              : 'btn-primary'
          "
          :disabled="!canConfirmDecision"
          @click="submitDecision"
        >
          <Loader2 v-if="decisionModal.submitting" :size="14" class="spin" />
          <span>
            {{
              decisionModal.submitting
                ? '处理中...'
                : decisionModal.action === 'approve'
                  ? '确认发送'
                  : decisionModal.action === 'reject'
                    ? '确认拒绝'
                    : '确认提交'
            }}
          </span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.drafts-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.drafts-split {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.drafts-list-pane {
  overflow: hidden;
}

.pane-head {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--bg-subtle);
}

.draft-items {
  max-height: 640px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.draft-item {
  width: 100%;
  text-align: left;
  border: none;
  border-bottom: 1px solid var(--border-subtle);
  background: transparent;
  padding: 13px 16px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: background-color 0.12s ease;
}

.draft-item:last-child {
  border-bottom: none;
}

.draft-item:hover {
  background: var(--bg-subtle);
}

.draft-item.active {
  background: var(--bg-active);
  box-shadow: inset 3px 0 0 var(--accent);
}

.draft-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.draft-item-time {
  font-size: 11.5px;
  color: var(--text-muted);
}

.draft-item-subject {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.draft-item-to {
  font-size: 12px;
  color: var(--text-secondary);
}

.draft-item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.attach-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--info);
  flex-shrink: 0;
}

.draft-detail-pane {
  overflow: hidden;
}

.detail-header {
  padding: 18px 20px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.detail-title-wrap {
  min-width: 0;
  flex: 1;
}

.detail-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 7px;
}

.detail-id {
  font-size: 11.5px;
  color: var(--text-muted);
}

.detail-subject {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-word;
}

.detail-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.detail-meta-grid {
  padding: 14px 20px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.meta-row {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  font-size: 13px;
}

.meta-key {
  color: var(--text-muted);
  font-size: 12.5px;
}

.meta-val {
  color: var(--text-primary);
  word-break: break-all;
}

.recipient-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.muted-text {
  color: var(--text-muted);
}

.detail-body-section {
  padding: 18px 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.body-section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.mail-body-box {
  padding: 16px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.7;
  font-size: 13.5px;
  color: var(--text-primary);
  min-height: 160px;
}

.confirm-summary {
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 13px;
}

.summary-line {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  gap: 8px;
  word-break: break-word;
}

.summary-key {
  color: var(--text-muted);
  font-size: 12.5px;
}

.confirm-body-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-caption {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}

.preview-scroll {
  max-height: 200px;
  overflow-y: auto;
  padding: 12px 13px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--code-bg);
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.6;
}

.human-check-box {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 11px 13px;
  border-radius: 9px;
  border: 1px solid var(--warning-border);
  background: var(--warning-soft);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.human-check-box input[type='checkbox'] {
  margin-top: 3px;
  accent-color: var(--accent);
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}

@media (max-width: 980px) {
  .drafts-split {
    grid-template-columns: 1fr;
  }

  .draft-items {
    max-height: 280px;
  }
}

@media (max-width: 540px) {
  .meta-row {
    grid-template-columns: 1fr;
    gap: 3px;
  }
}
</style>
