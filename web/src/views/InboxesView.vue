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
import PrefixRules from '../components/PrefixRules.vue'
import type { Preferences } from '../../../src/prefix'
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
const sourceFilter = ref('')
const channel = ref('')
function channelOf(a:{source:string,primary:boolean}){
  if(a.primary)return 'primary'
  if(a.source?.startsWith('api:'))return 'api'
  return ['admin','manual'].includes(a.source)?'manual':'mcp'
}
const callerFilter = ref('')
const callers=computed(()=>options(new Map(props.state.accounts.flatMap(a=>(a.callers??[]).map(c=>[c.id,c.name] as const)))))
const domainFilter = ref('')
const suffix = (email:string) => email.split('@').pop()!.toLowerCase()
const suffixes = computed(() => [...new Set(props.state.accounts.map(a => suffix(a.email)))].sort())
const sources = computed(() => options(new Map(props.state.accounts.map(a=>[a.source,a.sourceName]))))
function options(names:Map<string,string>){
  const labels = [...names.values()]
  return [...names].map(([value,name])=>({
    value, label:value.startsWith('legacy:')?name+' · 历史':labels.indexOf(name)===labels.lastIndexOf(name)?name:name+' · '+value.slice(0,8)
  })).sort((a,b)=>a.label.localeCompare(b.label,'zh-CN'))
}
function clearFilters(){
  groupFilter.value='__all__'
  channel.value=domainFilter.value=callerFilter.value=sourceFilter.value=query.value=''
  scopeFilter.value='all'
}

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
    if (callerFilter.value && !acc.callers?.some(c=>c.id===callerFilter.value))return false
    if (channel.value && channelOf(acc)!==channel.value) return false
    if (sourceFilter.value && acc.source!==sourceFilter.value) return false
    if (domainFilter.value && suffix(acc.email)!==domainFilter.value) return false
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
      (acc.sourceName||'').toLowerCase().includes(q) ||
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
const generated=ref('')
const automatic=ref(true)
const prefs=reactive<Preferences>({pattern:'mixed',randomLength:10,startsWith:''})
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
  createForm.group = '手动创建'
  const {pattern,randomLength,startsWith}=props.state.settings
  Object.assign(prefs,{pattern,randomLength,startsWith})
  automatic.value=true
  generated.value=''
  createOpen.value = true
}

const localPart=computed(()=>automatic.value?generated.value:createForm.prefix.trim().toLowerCase())
const previewAddress = computed(() => {
  const prefix = localPart.value || '…'
  const domain = createForm.domain.trim() || props.state.settings.defaultDomain || '域名'
  return `${prefix}@${domain}`
})

const conflict=computed(()=>props.state.accounts.some(a=>a.email.toLowerCase()===previewAddress.value.toLowerCase()))
async function submitCreateInbox() {
  if (conflict.value || localPart.value.length<2 || createSubmitting.value) return
  createSubmitting.value = true
  try {
    const res = await postCreateInbox({
      prefix: localPart.value,
      domain: createForm.domain,
      name: createForm.name,
      group: createForm.group
    })
    createOpen.value = false
    clearFilters()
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

    <div class="filters">
      <select v-model="channel" class="select" aria-label="按创建方式筛选">
        <option value="">全部创建方式</option><option value="manual">手动创建</option>
        <option value="api">API 创建</option><option value="mcp">MCP 创建</option>
      </select>
      <select v-model="sourceFilter" class="select" aria-label="按创建客户端筛选">
        <option value="">全部创建来源</option>
        <option v-for="item in sources" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
      <select v-model="callerFilter" class="select" aria-label="按调用客户端筛选" title="近 30 天成功操作过该邮箱的客户端，历史记录按名称归类">
        <option value="">调用客户端 · 近 30 天</option>
        <option v-for="caller in callers" :key="caller.value" :value="caller.value">{{caller.label}}</option>
      </select>
      <select v-model="domainFilter" class="select mono" aria-label="按邮箱后缀筛选">
        <option value="">全部邮箱后缀</option>
        <option v-for="suffix in suffixes" :key="suffix" :value="suffix">@{{ suffix }}</option>
      </select>
      <span class="field-hint">匹配 {{ filteredAccounts.length }} / {{ counts.all }}</span>
      <button type="button" class="btn btn-ghost btn-sm" @click="clearFilters">重置筛选</button>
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
                    <span v-if="!acc.primary" class="badge source-label" :title="acc.sourceName">{{acc.sourceName}}</span>
                    <span v-if="channelOf(acc)==='api'" class="badge badge-accent">API 创建</span>
                    <span v-if="acc.managed" class="badge badge-success">
                      MCP 托管
                    </span>
                  </div>
                </div>
              </td>
              <td data-title="名称">{{ acc.name || '—' }}</td>
              <td data-title="分组">
                <span v-if="acc.group" class="badge">{{ acc.group }}</span>
                <span v-else class="muted-text">未分组</span>
              </td>
              <td class="num" data-title="未读">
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
      subtitle="本次选择仅用于当前地址，可在设置中保存默认偏好。"
      @close="createOpen = false"
    >
      <form id="create-inbox-form" class="modal-form" @submit.prevent="submitCreateInbox">
        <div class="segmented">
          <button type="button" class="segmented-btn" :class="{active:automatic}" @click="automatic=true">按偏好生成</button>
          <button type="button" class="segmented-btn" :class="{active:!automatic}" @click="automatic=false">手动输入</button>
        </div>
        <PrefixRules v-if="automatic" v-model:pattern="prefs.pattern" v-model:length="prefs.randomLength"
          v-model:starts-with="prefs.startsWith" @preview="generated=$event" />
        <div class="address-preview">
          <span class="preview-label">地址预览</span>
          <code class="mono preview-value">{{ previewAddress }}</code>
          <span v-if="conflict" role="alert" class="field-hint">此地址已在邮箱列表中，请换一个。</span>
        </div>

        <div class="form-row-2">
          <div v-if="!automatic" class="field">
            <label class="field-label" for="inbox-prefix">完整前缀</label>
            <input
              id="inbox-prefix"
              v-model="createForm.prefix"
              type="text"
              class="input mono"
              autocomplete="off"
              minlength="2" maxlength="64" required placeholder="2–64 位"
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
          :disabled="createSubmitting || conflict || localPart.length<2"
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

.filters { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
.filters .select {width:min(215px,100%);min-width:0}
.source-label {max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block}
@media(max-width:600px){.filters .select{flex:1 1 43%}.filters .field-hint{flex-basis:55%}}
.group-select {
  max-width: 220px;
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

@media (max-width: 780px) {
  .toolbar-group {width:100%;min-width:0}
  .toolbar-group .search-box {flex:1 1 100%;min-width:0;max-width:none}
  .toolbar-group .segmented {flex:1 1 auto;justify-content:space-evenly}
  .toolbar-group .group-select {flex:1;min-width:110px;max-width:100%}
  .toolbar > .btn {width:100%}
  .data-table, .data-table tbody {display:block}
  .data-table thead {display:none}
  .data-table tr {display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr) auto;gap:10px;padding:14px;border-bottom:1px solid var(--border-subtle)}
  .data-table tr:last-child {border:0}
  .data-table td {padding:0;border:0;min-width:0;overflow-wrap:anywhere}
  .data-table td:first-child,.data-table td:last-child {grid-column:1/-1}
  .data-table td[data-title]::before {content:attr(data-title);display:block;color:var(--text-muted);font-size:12px;margin-bottom:3px}
  .data-table .badge {white-space:normal;max-width:100%;overflow-wrap:anywhere}
  .email-copy-btn {max-width:100%;overflow-wrap:anywhere}
  .actions-cell {justify-content:space-between;flex-wrap:wrap}
}
@media (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
