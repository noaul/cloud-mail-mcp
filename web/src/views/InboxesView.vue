<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  AlertTriangle,
  Copy,
  FolderEdit,
  Inbox,
  Loader2,
  Pencil,
  Plus,
  Search,
  Shield,
  Trash2
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import type { Account, AppState } from '../types'
import { ApiError, postCreateInbox, postManageInbox } from '../api'
import { copyToClipboard } from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'refresh'): Promise<void>
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const query = ref('')
const scopeFilter = ref<'all' | 'managed' | 'primary'>('all')
const groupFilter = ref('__all__')

const existingGroups = computed(() => {
  const set = new Set<string>()
  for (const acc of props.state.accounts) {
    if (acc.group && acc.group.trim()) set.add(acc.group.trim())
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

const filteredAccounts = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.state.accounts.filter((acc) => {
    if (scopeFilter.value === 'managed' && !acc.managed) return false
    if (scopeFilter.value === 'primary' && !acc.primary) return false
    if (groupFilter.value === '__none__' && acc.group) return false
    if (
      groupFilter.value !== '__all__' &&
      groupFilter.value !== '__none__' &&
      acc.group !== groupFilter.value
    ) {
      return false
    }
    if (!q) return true
    return (
      acc.email.toLowerCase().includes(q) ||
      (acc.name || '').toLowerCase().includes(q) ||
      (acc.group || '').toLowerCase().includes(q)
    )
  })
})

const counts = computed(() => ({
  all: props.state.accounts.length,
  managed: props.state.accounts.filter((a) => a.managed).length,
  primary: props.state.accounts.filter((a) => a.primary).length
}))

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

async function handleCopyEmail(email: string) {
  const ok = await copyToClipboard(email)
  if (ok) toast.success(`已复制 ${email}`)
  else toast.error('复制失败')
}

// Create Inbox modal
const createOpen = ref(false)
const createSubmitting = ref(false)
const createForm = reactive({
  prefix: '',
  domain: '',
  name: '',
  group: ''
})

const inboxDomainOptions = computed(() => {
  const list = [...props.state.domains]
  const def = props.state.settings.defaultDomain?.trim()
  if (def && list.includes(def)) return [def, ...list.filter(d => d !== def)]
  return list
})

function openCreateModal() {
  createForm.prefix = ''
  createForm.domain = inboxDomainOptions.value[0] || ''
  createForm.name = ''
  createForm.group = ''
  createOpen.value = true
}

const previewAddress = computed(() => {
  const prefix = createForm.prefix.trim() || `<随机 ${props.state.settings.randomLength || 8} 位>`
  const domain = createForm.domain.trim() || props.state.settings.defaultDomain || '域名'
  return `${prefix}@${domain}`
})

async function submitCreateInbox() {
  createSubmitting.value = true
  try {
    const res = await postCreateInbox({
      prefix: createForm.prefix,
      domain: createForm.domain,
      name: createForm.name,
      group: createForm.group
    })
    createOpen.value = false
    toast.success(res.email ? `已创建邮箱 ${res.email}` : '邮箱创建成功')
    await emit('refresh')
  } catch (err) {
    handleError(err, '创建邮箱失败')
  } finally {
    createSubmitting.value = false
  }
}

// Rename / Group modal
const editModal = reactive<{
  open: boolean
  mode: 'rename' | 'group'
  account: Account | null
  value: string
  submitting: boolean
}>({
  open: false,
  mode: 'rename',
  account: null,
  value: '',
  submitting: false
})

function openEditModal(account: Account, mode: 'rename' | 'group') {
  editModal.account = account
  editModal.mode = mode
  editModal.value = mode === 'rename' ? account.name || '' : account.group || ''
  editModal.open = true
}

async function submitEditModal() {
  if (!editModal.account) return
  editModal.submitting = true
  try {
    if (editModal.mode === 'rename') {
      await postManageInbox({
        action: 'rename',
        accountId: editModal.account.id,
        name: editModal.value.trim()
      })
      toast.success('邮箱名称已更新')
    } else {
      await postManageInbox({
        action: 'group',
        accountId: editModal.account.id,
        group: editModal.value.trim()
      })
      toast.success('邮箱分组已更新')
    }
    editModal.open = false
    await emit('refresh')
  } catch (err) {
    handleError(err, '保存修改失败')
  } finally {
    editModal.submitting = false
  }
}

// Delete modal
const deleteModal = reactive<{
  open: boolean
  account: Account | null
  confirmEmail: string
  submitting: boolean
}>({
  open: false,
  account: null,
  confirmEmail: '',
  submitting: false
})

function openDeleteModal(account: Account) {
  if (account.primary) {
    toast.warning('主账号邮箱受保护，禁止删除')
    return
  }
  deleteModal.account = account
  deleteModal.confirmEmail = ''
  deleteModal.open = true
}

const canConfirmDelete = computed(
  () =>
    !!deleteModal.account &&
    !deleteModal.account.primary &&
    deleteModal.confirmEmail.trim() === deleteModal.account.email
)

async function submitDelete() {
  if (!deleteModal.account || !canConfirmDelete.value) return
  deleteModal.submitting = true
  try {
    await postManageInbox({
      action: 'delete',
      accountId: deleteModal.account.id,
      confirmEmail: deleteModal.confirmEmail.trim()
    })
    const deletedEmail = deleteModal.account.email
    deleteModal.open = false
    toast.success(`已删除邮箱 ${deletedEmail}`)
    await emit('refresh')
  } catch (err) {
    handleError(err, '删除邮箱失败')
  } finally {
    deleteModal.submitting = false
  }
}
</script>

<template>
  <div class="inboxes-view">
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="search-box">
          <Search :size="15" class="search-box-icon" />
          <input
            v-model="query"
            type="search"
            class="input"
            placeholder="搜索邮箱地址、名称或分组..."
          />
        </div>

        <div class="segmented" role="tablist" aria-label="邮箱类型筛选">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: scopeFilter === 'all' }"
            @click="scopeFilter = 'all'"
          >
            <span>全部</span>
            <span class="segmented-count">{{ counts.all }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: scopeFilter === 'managed' }"
            @click="scopeFilter = 'managed'"
          >
            <span>MCP 托管</span>
            <span class="segmented-count">{{ counts.managed }}</span>
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: scopeFilter === 'primary' }"
            @click="scopeFilter = 'primary'"
          >
            <span>主账号</span>
            <span class="segmented-count">{{ counts.primary }}</span>
          </button>
        </div>

        <select
          v-if="existingGroups.length > 0"
          v-model="groupFilter"
          class="select group-select"
          aria-label="按分组筛选"
        >
          <option value="__all__">全部分组</option>
          <option value="__none__">未分组</option>
          <option v-for="g in existingGroups" :key="g" :value="g">
            {{ g }}
          </option>
        </select>
      </div>

      <button type="button" class="btn btn-primary" @click="openCreateModal">
        <Plus :size="15" />
        <span>创建邮箱</span>
      </button>
    </div>

    <div class="card">
      <div v-if="filteredAccounts.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <Inbox :size="18" />
        </div>
        <div class="empty-state-title">
          {{ state.accounts.length === 0 ? '暂无邮箱记录' : '没有匹配的邮箱' }}
        </div>
        <div class="empty-state-desc">
          {{
            state.accounts.length === 0
              ? '点击右上角「创建邮箱」新建第一个 MCP 托管地址。'
              : '尝试调整搜索关键词或切换筛选条件。'
          }}
        </div>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>邮箱地址</th>
              <th>名称</th>
              <th>分组</th>
              <th>未读</th>
              <th style="text-align: right">操作</th>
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
                    <span v-if="acc.primary" class="badge badge-accent">
                      <Shield :size="11" />
                      主账号
                    </span>
                    <span v-if="acc.managed" class="badge badge-success">
                      MCP 托管
                    </span>
                  </div>
                </div>
              </td>
              <td>{{ acc.name || '—' }}</td>
              <td>
                <span v-if="acc.group" class="badge">{{ acc.group }}</span>
                <span v-else class="muted-text">未分组</span>
              </td>
              <td class="num">
                <span
                  v-if="acc.unread > 0"
                  class="badge badge-info"
                >
                  {{ acc.unread }}
                </span>
                <span v-else class="muted-text">0</span>
              </td>
              <td>
                <div class="actions-cell">
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    title="重命名"
                    @click="openEditModal(acc, 'rename')"
                  >
                    <Pencil :size="13" />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    title="调整分组"
                    @click="openEditModal(acc, 'group')"
                  >
                    <FolderEdit :size="13" />
                    <span>分组</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-danger-ghost btn-sm"
                    :disabled="acc.primary || !state.settings.allowDelete"
                    :title="acc.primary ? '主账号地址不可删除' : !state.settings.allowDelete ? '请在设置中开启删除权限' : '删除邮箱'"
                    @click="openDeleteModal(acc)"
                  >
                    <Trash2 :size="13" />
                    <span>删除</span>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Create Inbox Modal -->
    <BaseModal
      :open="createOpen"
      title="创建新邮箱"
      subtitle="留空前缀时由服务端按策略随机生成地址"
      @close="createOpen = false"
    >
      <form id="create-inbox-form" class="modal-form" @submit.prevent="submitCreateInbox">
        <div class="address-preview">
          <span class="preview-label">地址预览</span>
          <code class="mono preview-value">{{ previewAddress }}</code>
        </div>

        <div class="form-row-2">
          <div class="field">
            <label class="field-label" for="inbox-prefix">邮箱前缀（可选）</label>
            <input
              id="inbox-prefix"
              v-model="createForm.prefix"
              type="text"
              class="input mono"
              autocomplete="off"
              :placeholder="`留空则随机生成 ${state.settings.randomLength || 8} 位`"
            />
          </div>

          <div class="field">
            <label class="field-label" for="inbox-domain">域名</label>
            <select
              v-if="inboxDomainOptions.length > 0"
              id="inbox-domain"
              v-model="createForm.domain"
              class="select mono"
            >
              <option v-for="d in inboxDomainOptions" :key="d" :value="d">
                {{ d }}
              </option>
            </select>
            <input
              v-else
              id="inbox-domain"
              v-model="createForm.domain"
              type="text"
              class="input mono"
              placeholder="例如 uov.me"
            />
          </div>
        </div>

        <div class="form-row-2">
          <div class="field">
            <label class="field-label" for="inbox-name">发件显示名（可选）</label>
            <input
              id="inbox-name"
              v-model="createForm.name"
              type="text"
              class="input"
              placeholder="收件人可见，私有备注可用分组"
            />
          </div>

          <div class="field">
            <label class="field-label" for="inbox-group">所属分组（可选）</label>
            <input
              id="inbox-group"
              v-model="createForm.group"
              type="text"
              class="input"
              list="existing-group-options"
              placeholder="输入新分组或选择已有分组"
            />
            <datalist id="existing-group-options">
              <option v-for="g in existingGroups" :key="g" :value="g" />
            </datalist>
          </div>
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="createSubmitting"
          @click="createOpen = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="create-inbox-form"
          class="btn btn-primary"
          :disabled="createSubmitting"
        >
          <Loader2 v-if="createSubmitting" :size="14" class="spin" />
          <span>{{ createSubmitting ? '创建中...' : '确认创建' }}</span>
        </button>
      </template>
    </BaseModal>

    <!-- Rename / Group Modal -->
    <BaseModal
      :open="editModal.open"
      :title="editModal.mode === 'rename' ? '重命名邮箱' : '调整邮箱分组'"
      :subtitle="editModal.account?.email"
      width="sm"
      @close="editModal.open = false"
    >
      <form id="edit-inbox-form" class="modal-form" @submit.prevent="submitEditModal">
        <div class="field">
          <label class="field-label" for="edit-inbox-val">
            {{ editModal.mode === 'rename' ? '新名称' : '分组名称' }}
          </label>
          <input
            id="edit-inbox-val"
            v-model="editModal.value"
            type="text"
            class="input"
            :list="editModal.mode === 'group' ? 'existing-group-options' : undefined"
            :placeholder="
              editModal.mode === 'rename'
                ? '输入邮箱显示名称，留空可清除'
                : '输入分组名称，留空表示未分组'
            "
          />
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="editModal.submitting"
          @click="editModal.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="edit-inbox-form"
          class="btn btn-primary"
          :disabled="editModal.submitting"
        >
          <Loader2 v-if="editModal.submitting" :size="14" class="spin" />
          <span>保存</span>
        </button>
      </template>
    </BaseModal>

    <!-- Strict Delete Confirmation Modal -->
    <BaseModal
      :open="deleteModal.open"
      title="确认删除邮箱"
      subtitle="该操作不可撤销，请仔细核对目标邮箱地址"
      width="sm"
      @close="deleteModal.open = false"
    >
      <div class="callout callout-danger">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          即将停用邮箱地址 <strong class="mono">{{ deleteModal.account?.email }}</strong>。邮件记录保留，MCP 无法自动恢复该地址。
        </div>
      </div>

      <div v-if="!state.settings.allowDelete" class="callout callout-warning">
        <AlertTriangle :size="16" class="callout-icon" />
        <div>
          提示：当前「设置」中的全局删除开关为关闭状态，若后端策略拦截该删除请求，请先在「设置」中开启。
        </div>
      </div>

      <form id="delete-inbox-form" class="modal-form" @submit.prevent="submitDelete">
        <div class="field">
          <label class="field-label" for="confirm-delete-email">
            请输入完整邮箱地址以确认删除
          </label>
          <input
            id="confirm-delete-email"
            v-model="deleteModal.confirmEmail"
            type="text"
            class="input mono"
            autocomplete="off"
            spellcheck="false"
            :placeholder="deleteModal.account?.email"
          />
          <span class="field-hint">
            必须与 <code class="mono">{{ deleteModal.account?.email }}</code> 完全一致
          </span>
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="deleteModal.submitting"
          @click="deleteModal.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="delete-inbox-form"
          class="btn btn-danger"
          :disabled="!canConfirmDelete || deleteModal.submitting"
        >
          <Loader2 v-if="deleteModal.submitting" :size="14" class="spin" />
          <span>{{ deleteModal.submitting ? '删除中...' : '确认删除地址' }}</span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.inboxes-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.group-select {
  width: auto;
  min-width: 120px;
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

.muted-text {
  color: var(--text-muted);
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.form-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.address-preview {
  padding: 10px 13px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.preview-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.preview-value {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-all;
}

@media (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
