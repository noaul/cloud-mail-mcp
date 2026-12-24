<script setup lang="ts">
import { computed, reactive } from 'vue'
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import {
  ACCESS_MODE_META,
  PERMISSION_LIST,
  PERMISSION_MAP,
  type AccessMode,
  type AppState,
  type Client
} from '../types'
import {
  ApiError,
  postCreateClient,
  postRevokeClient,
  postUpdateClient
} from '../api'
import { copyToClipboard, formatDateTime } from '../utils/format'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'refresh'): Promise<void>
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const sortedClients = computed(() =>
  [...props.state.clients].sort((a, b) => b.created - a.created)
)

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

// Create / Edit Client Modal
const formModal = reactive<{
  open: boolean
  editingId: string | null
  name: string
  kind: string
  permissions: string[]
  mode: AccessMode
  accounts: number[]
  accountQuery: string
  submitting: boolean
}>({
  open: false,
  editingId: null,
  name: '',
  kind: '',
  permissions: ['read'],
  mode: 'managed',
  accounts: [],
  accountQuery: '',
  submitting: false
})

function openCreateClient() {
  formModal.editingId = null
  formModal.name = ''
  formModal.kind = ''
  formModal.permissions = ['read']
  formModal.mode = 'managed'
  formModal.accounts = []
  formModal.accountQuery = ''
  formModal.open = true
}

function openEditClient(client: Client) {
  formModal.editingId = client.id
  formModal.name = client.name
  formModal.kind = client.kind
  formModal.permissions = [...client.permissions]
  formModal.mode = client.mode
  formModal.accounts = [...client.accounts]
  formModal.accountQuery = ''
  formModal.open = true
}

const filteredSelectableAccounts = computed(() => {
  const q = formModal.accountQuery.trim().toLowerCase()
  if (!q) return props.state.accounts
  return props.state.accounts.filter(
    (a) =>
      a.email.toLowerCase().includes(q) ||
      (a.name || '').toLowerCase().includes(q) ||
      (a.group || '').toLowerCase().includes(q)
  )
})

function togglePermission(key: string) {
  const idx = formModal.permissions.indexOf(key)
  if (idx >= 0) {
    formModal.permissions.splice(idx, 1)
  } else {
    formModal.permissions.push(key)
  }
}

function toggleAccount(id: number) {
  const idx = formModal.accounts.indexOf(id)
  if (idx >= 0) {
    formModal.accounts.splice(idx, 1)
  } else {
    formModal.accounts.push(id)
  }
}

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
  if (formModal.permissions.length === 0) {
    toast.warning('请至少勾选一项权限')
    return
  }
  if (formModal.mode === 'selected' && formModal.accounts.length === 0) {
    toast.warning('当前为「指定邮箱」模式，请至少勾选一个邮箱')
    return
  }

  formModal.submitting = true
  try {
    const accountsPayload =
      formModal.mode !== 'all' ? [...formModal.accounts] : []

    if (formModal.editingId) {
      await postUpdateClient({
        id: formModal.editingId,
        permissions: [...formModal.permissions],
        mode: formModal.mode,
        accounts: accountsPayload
      })
      formModal.open = false
      toast.success('客户端授权已更新')
      await emit('refresh')
    } else {
      const createdName = formModal.name.trim()
      const res = await postCreateClient({
        name: createdName,
        permissions: [...formModal.permissions],
        mode: formModal.mode,
        accounts: accountsPayload
      })
      formModal.open = false
      toast.success(`已创建客户端「${createdName}」`)
      if (res.token) {
        tokenModal.clientName = createdName
        tokenModal.token = res.token
        tokenModal.copiedRaw = false
        tokenModal.copiedHeader = false
        tokenModal.open = true
      }
      await emit('refresh')
    }
  } catch (err) {
    handleError(err, formModal.editingId ? '更新客户端失败' : '创建客户端失败')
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
    await postRevokeClient(revokeModal.client.id)
    const name = revokeModal.client.name
    revokeModal.open = false
    toast.success(`已吊销客户端「${name}」`)
    await emit('refresh')
  } catch (err) {
    handleError(err, '吊销客户端失败')
  } finally {
    revokeModal.submitting = false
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
              ? '全局删除已开启：拥有 delete 权限的客户端可删除非主邮箱'
              : '全局删除已关闭：所有客户端均无法执行删除操作'
          }}
        </span>
      </div>

      <button type="button" class="btn btn-primary" @click="openCreateClient">
        <Plus :size="15" />
        <span>新建客户端令牌</span>
      </button>
    </div>

    <div class="card">
      <div v-if="sortedClients.length === 0" class="empty-state">
        <div class="empty-state-icon">
          <KeyRound :size="18" />
        </div>
        <div class="empty-state-title">尚未授权任何客户端</div>
        <div class="empty-state-desc">
          可点击「新建客户端令牌」签发最小权限 Bearer 令牌，或由支持 OAuth 的 MCP 客户端发起授权。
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
                {{ ACCESS_MODE_META[client.mode]?.short || client.mode }}
              </span>
            </div>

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
                :title="
                  perm === 'delete' && !state.settings.allowDelete
                    ? '已授予 delete，但全局删除开关当前关闭，不会生效'
                    : PERMISSION_MAP[perm]?.desc
                "
              >
                <span class="mono">{{ perm }}</span>
                <span>{{ PERMISSION_MAP[perm]?.label || perm }}</span>
                <span
                  v-if="perm === 'delete' && !state.settings.allowDelete"
                  class="perm-muted-tag"
                >
                  (全局关闭)
                </span>
              </span>
            </div>

            <div class="client-meta">
              <span class="num">创建于 {{ formatDateTime(client.created) }}</span>
              <span class="meta-sep">·</span>
              <span class="mono">ID: {{ client.id }}</span>
              <template v-if="client.mode === 'selected' || (client.mode === 'managed' && client.accounts.length)">
                <span class="meta-sep">·</span>
                <span>
                  授权邮箱（{{ client.accounts.length }}）：
                  <template v-if="client.accounts.length > 0">
                    <span class="mono">
                      {{
                        client.accounts
                          .slice(0, 3)
                          .map(accountEmailById)
                          .join('、')
                      }}
                    </span>
                    <span v-if="client.accounts.length > 3">
                      等 {{ client.accounts.length }} 个
                    </span>
                  </template>
                  <template v-else>未指定</template>
                </span>
              </template>
            </div>
          </div>

          <div class="client-actions">
            <button
              type="button"
              class="btn btn-sm"
              @click="openEditClient(client)"
            >
              <Pencil :size="13" />
              <span>编辑权限</span>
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

    <!-- Create / Edit Client Modal -->
    <BaseModal
      :open="formModal.open"
      :title="formModal.editingId ? '编辑客户端权限' : '新建客户端令牌'"
      :subtitle="
        formModal.editingId
          ? `${formModal.name}（${kindLabel(formModal.kind)}）`
          : '创建后将生成仅显示一次的 Bearer 访问令牌，建议遵循最小权限原则'
      "
      width="lg"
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
            placeholder="例如：Cursor 本地助手、自动化脚本"
          />
        </div>

        <div class="field">
          <label class="field-label">功能权限</label>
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
              当前全局删除开关处于关闭状态。即使勾选 <code>delete</code>，仍需在「设置」中开启全局删除后才会真正允许删除非主邮箱。
            </div>
          </div>
        </div>

        <div class="field">
          <label class="field-label">邮箱访问范围（仅原 Cloud Mail）</label>
          <div class="mode-list">
            <label
              v-for="modeKey in (['managed', 'selected', 'all'] as AccessMode[])"
              :key="modeKey"
              class="mode-option"
              :class="{ checked: formModal.mode === modeKey }"
            >
              <input
                v-model="formModal.mode"
                type="radio"
                name="client-access-mode"
                :value="modeKey"
              />
              <div>
                <div class="mode-label">{{ ACCESS_MODE_META[modeKey].label }}</div>
                <div class="mode-desc">{{ ACCESS_MODE_META[modeKey].desc }}</div>
              </div>
            </label>
          </div>
        </div>

        <div v-if="formModal.mode !== 'all'" class="field">
          <div class="selected-head">
            <label class="field-label">
              选择可访问的邮箱（已选 {{ formModal.accounts.length }} 个）
            </label>
            <input
              v-model="formModal.accountQuery"
              type="search"
              class="input input-compact"
              placeholder="筛选邮箱..."
            />
          </div>

          <div v-if="state.accounts.length === 0" class="callout">
            暂无可选邮箱，请先在「邮箱管理」中创建邮箱。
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
            </label>
          </div>
        </div>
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
                  ? '保存更改'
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
          <strong>此访问令牌仅展示一次</strong>，关闭窗口后服务端不会再次明文返回。请立即复制并妥善保存在你的客户端配置中。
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
          确定要吊销客户端 <strong>{{ revokeModal.client?.name }}</strong> 吗？吊销后其令牌或 OAuth 凭证会立即失效，无法再访问任何邮箱数据。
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
  gap: 8px;
  flex-wrap: wrap;
}

.client-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.client-perms {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.perm-muted-tag {
  font-size: 10.5px;
  opacity: 0.85;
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
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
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

.input-compact {
  height: 30px;
  width: 190px;
  font-size: 12.5px;
}

.account-picker {
  max-height: 190px;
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
</style>
