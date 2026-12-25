<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  FileCheck2,
  Loader2,
  Paperclip,
  Send,
  XCircle
} from 'lucide-vue-next'
import ComposeDialog from '../components/ComposeDialog.vue'
import BaseModal from '../components/BaseModal.vue'
import {
  DRAFT_STATUS_META,
  type AppState,
  type Draft,
  type DraftStatus
} from '../types'
import { ApiError, postDraftAction } from '../api'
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
const editor=ref<{mode:'write'|'sign'; draft?:Draft}|null>(null)
function saved(id?:string) {
  editor.value=null
  if(id){statusFilter.value='all';selectedId.value=id}
  emit('refresh')
}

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
    { key: 'pending', label: '历史草稿' },
    { key: 'draft', label: '草稿' },
    { key: 'sending', label: '发送中' },
    { key: 'sent', label: '已发送' },
    { key: 'rejected', label: '已取消' }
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

const draftModal = reactive<{
  open: boolean
  draft: Draft | null
  action: 'send' | 'cancel'
  submitting: boolean
}>({ open: false, draft: null, action: 'send', submitting: false })

function openDraftModal(draft: Draft, action: 'send' | 'cancel') {
  Object.assign(draftModal,{draft,action,open:true})
}

async function submitDraftAction() {
  if (!draftModal.draft || draftModal.submitting) return
  draftModal.submitting = true
  try {
    await postDraftAction({
      id: draftModal.draft.id,
      revision: draftModal.draft.revision,
      action: draftModal.action
    })
    const actionText = draftModal.action === 'send' ? '邮件已发送' : '已取消草稿'
    draftModal.open = false
    toast.success(actionText)
    await emit('refresh')
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        emit('unauthorized')
        return
      }
      toast.error(err.message)
      await emit('refresh')
    } else {
      toast.error('更新草稿失败')
    }
  } finally {
    draftModal.submitting = false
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
      <div class="write-actions">
        <button class="btn" @click="editor={mode:'sign'}">邮箱签名</button>
        <button class="btn btn-primary" :disabled="!state.settings.enabled || !state.accounts.length" @click="editor={mode:'write'}">写邮件</button>
      </div>
    </div>
    <ComposeDialog v-if="editor" :state="state" :draft="editor.draft" :mode="editor.mode"
      @saved="saved" @close="editor=null" @unauthorized="emit('unauthorized')" />

    <div v-if="filteredDrafts.length === 0" class="card">
      <div class="empty-state">
        <div class="empty-state-icon">
          <FileCheck2 :size="18" />
        </div>
        <div class="empty-state-title">
          {{ state.drafts.length === 0 ? '暂无草稿或发件记录' : '当前状态下无记录' }}
        </div>
        <div class="empty-state-desc">
          通过客户端发送的邮件和保存的草稿会显示在这里。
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
            <button class="btn" :disabled="!state.settings.enabled" @click="editor={mode:'write',draft:activeDraft}">编辑</button>
            <button type="button" class="btn btn-primary" :disabled="!state.settings.enabled" @click="openDraftModal(activeDraft,'send')">
              <Send :size="14" /> 发送草稿
            </button>
            <button type="button" class="btn btn-danger-ghost" @click="openDraftModal(activeDraft,'cancel')">
              <XCircle :size="14" /> 取消草稿
            </button>
          </div>
        </div>

        <div v-if="activeDraft.status==='unknown'" class="callout callout-warning">投递结果未确认，请先核对原邮箱已发送记录，避免重复发送。</div>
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
          <template v-if="activeDraft.html">
            <iframe class="mail-preview" sandbox="" referrerpolicy="no-referrer" title="邮件排版预览"
              :srcdoc="`<!doctype html><meta charset=utf-8><meta http-equiv='Content-Security-Policy' content=&quot;default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'&quot;><style>body{margin:20px;color:#1f2937}a{pointer-events:none}table{border-collapse:collapse}pre{white-space:pre-wrap}</style>${activeDraft.html}`" />
            <details><summary>纯文本版本</summary><div class="mail-body-box">{{ activeDraft.text }}</div></details>
          </template>
          <div v-else class="mail-body-box">{{ activeDraft.text || '（正文为空）' }}</div>
        </div>
      </div>
    </div>

    <BaseModal :open="draftModal.open" :title="draftModal.action==='send'?'发送草稿':'取消草稿'" width="sm" @close="draftModal.open=false">
      <div class="callout callout-warning">
        <AlertTriangle :size="17" class="callout-icon" />
        <span v-if="draftModal.action==='send'">立即发送《{{ draftModal.draft?.subject }}》至 {{ draftModal.draft?.to.join(', ') }}，发出后无法撤回。</span>
        <span v-else>取消后将不能再发送这份草稿。</span>
      </div>
      <template #footer>
        <button type="button" class="btn" :disabled="draftModal.submitting" @click="draftModal.open=false">返回</button>
        <button type="button" class="btn btn-primary" :disabled="draftModal.submitting" @click="submitDraftAction">
          <Loader2 v-if="draftModal.submitting" :size="14" class="spin" />
          {{ draftModal.action==='send'?'立即发送':'确认取消' }}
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

.write-actions { display:flex; gap:8px; margin-left:auto; }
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

.mail-preview {
  width: 100%;
  height: clamp(260px, 42vh, 560px);
  background: white;
  border: 1px solid var(--border);
  border-radius: 12px;
  margin-bottom: 10px;
  pointer-events: auto;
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
