<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  Copy,
  FolderEdit,
  Inbox,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  X
} from 'lucide-vue-next'
import BaseModal from '../components/BaseModal.vue'
import PrefixRules from '../components/PrefixRules.vue'
import { generatePrefix, type Preferences, type PrefixMode } from '../../../src/prefix'
import type { Account, AppState } from '../types'
import {
  ApiError,
  postBatchCreateInboxes,
  postBatchManageInboxes,
  postCreateInbox,
  postManageInbox,
  type BatchCreateInboxItem
} from '../api'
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

function channelOf(a: { source: string; primary: boolean }) {
  if (a.primary) return 'primary'
  if (a.source?.startsWith('api:')) return 'api'
  return ['admin', 'manual'].includes(a.source) ? 'manual' : 'mcp'
}

const callerFilter = ref('')
const callers = computed(() =>
  options(
    new Map(
      props.state.accounts.flatMap((a) =>
        (a.callers ?? []).map((c) => [c.id, c.name] as const)
      )
    )
  )
)
const domainFilter = ref('')
const suffix = (email: string) => email.split('@').pop()!.toLowerCase()
const suffixes = computed(() =>
  [...new Set(props.state.accounts.map((a) => suffix(a.email)))].sort()
)
const sources = computed(() =>
  options(new Map(props.state.accounts.map((a) => [a.source, a.sourceName])))
)

function options(names: Map<string, string>) {
  const labels = [...names.values()]
  return [...names]
    .map(([value, name]) => ({
      value,
      label: value.startsWith('legacy:')
        ? name + ' · 历史'
        : labels.indexOf(name) === labels.lastIndexOf(name)
          ? name
          : name + ' · ' + value.slice(0, 8)
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
}

function clearFilters() {
  groupFilter.value = '__all__'
  channel.value =
    domainFilter.value =
    callerFilter.value =
    sourceFilter.value =
    query.value =
      ''
  scopeFilter.value = 'all'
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
    if (
      callerFilter.value &&
      !acc.callers?.some((c) => c.id === callerFilter.value)
    ) {
      return false
    }
    if (channel.value && channelOf(acc) !== channel.value) return false
    if (sourceFilter.value && acc.source !== sourceFilter.value) return false
    if (domainFilter.value && suffix(acc.email) !== domainFilter.value) {
      return false
    }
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
      (acc.sourceName || '').toLowerCase().includes(q) ||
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

const existingEmailSet = computed(
  () => new Set(props.state.accounts.map((a) => a.email.toLowerCase()))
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

async function handleCopyEmail(email: string) {
  const ok = await copyToClipboard(email)
  if (ok) toast.success(`已复制 ${email}`)
  else toast.error('复制失败')
}

// ==========================================
// Batch Selection & Batch Management
// ==========================================
const selectedIds = ref<number[]>([])

watch(
  () => props.state.accounts,
  (list) => {
    const valid = new Set(list.map((a) => a.id))
    selectedIds.value = selectedIds.value.filter((id) => valid.has(id))
  }
)

const selectedSet = computed(() => new Set(selectedIds.value))

const selectedAccounts = computed(() =>
  props.state.accounts.filter((a) => selectedSet.value.has(a.id))
)

const deletableSelectedAccounts = computed(() =>
  selectedAccounts.value.filter((a) => !a.primary)
)

const allFilteredSelected = computed(
  () =>
    filteredAccounts.value.length > 0 &&
    filteredAccounts.value.every((a) => selectedSet.value.has(a.id))
)

const someFilteredSelected = computed(
  () =>
    !allFilteredSelected.value &&
    filteredAccounts.value.some((a) => selectedSet.value.has(a.id))
)

function toggleSelectOne(id: number) {
  const idx = selectedIds.value.indexOf(id)
  if (idx >= 0) selectedIds.value.splice(idx, 1)
  else selectedIds.value.push(id)
}

function selectAllFiltered() {
  const set = new Set(selectedIds.value)
  for (const acc of filteredAccounts.value) set.add(acc.id)
  selectedIds.value = Array.from(set)
}

function toggleSelectAllFiltered() {
  if (allFilteredSelected.value) {
    const filteredSet = new Set(filteredAccounts.value.map((a) => a.id))
    selectedIds.value = selectedIds.value.filter((id) => !filteredSet.has(id))
  } else {
    selectAllFiltered()
  }
}

function clearSelection() {
  selectedIds.value = []
}

async function copySelectedEmails() {
  if (selectedAccounts.value.length === 0) return
  const text = selectedAccounts.value.map((a) => a.email).join('\n')
  const ok = await copyToClipboard(text)
  if (ok) toast.success(`已复制 ${selectedAccounts.value.length} 个邮箱地址`)
  else toast.error('复制失败')
}

// Batch Group / Batch Rename Modal
const batchManageModal = reactive<{
  open: boolean
  mode: 'group' | 'rename'
  value: string
  submitting: boolean
}>({
  open: false,
  mode: 'group',
  value: '',
  submitting: false
})

function openBatchManageModal(mode: 'group' | 'rename') {
  if (selectedAccounts.value.length === 0) return
  batchManageModal.mode = mode
  batchManageModal.value = ''
  batchManageModal.open = true
}

async function submitBatchManage() {
  const ids = selectedAccounts.value.map((a) => a.id)
  if (ids.length === 0 || batchManageModal.submitting) return
  const val = batchManageModal.value.trim()
  if (batchManageModal.mode === 'rename' && !val) {
    toast.warning('请输入显示名称')
    return
  }

  batchManageModal.submitting = true
  try {
    let okCount = 0
    let failCount = 0
    const chunkSize = batchManageModal.mode === 'group' ? 40 : 20
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize)
      const res =
        batchManageModal.mode === 'group'
          ? await postBatchManageInboxes({
              action: 'group',
              accountIds: chunk,
              group: val
            })
          : await postBatchManageInboxes({
              action: 'rename',
              accountIds: chunk,
              name: val
            })
      okCount += res.succeeded.length
      failCount += res.failed.length
    }
    batchManageModal.open = false
    if (failCount > 0) {
      toast.warning(`已更新 ${okCount} 个邮箱，${failCount} 个失败`)
    } else {
      toast.success(
        batchManageModal.mode === 'group'
          ? val
            ? `已将 ${okCount} 个邮箱设为「${val}」`
            : `已清空 ${okCount} 个邮箱的分组`
          : `已更新 ${okCount} 个邮箱的名称`
      )
    }
    await emit('refresh')
  } catch (err) {
    handleError(err, '批量修改失败')
  } finally {
    batchManageModal.submitting = false
  }
}

// Batch Delete Modal
const batchDeleteModal = reactive<{
  open: boolean
  confirmWord: string
  submitting: boolean
}>({
  open: false,
  confirmWord: '',
  submitting: false
})

function openBatchDeleteModal() {
  if (!props.state.settings.allowDelete) {
    toast.warning('请先在「系统设置」中开启允许删除邮箱')
    return
  }
  if (deletableSelectedAccounts.value.length === 0) {
    toast.warning('主账号受保护，不可删除')
    return
  }
  batchDeleteModal.confirmWord = ''
  batchDeleteModal.open = true
}

const canConfirmBatchDelete = computed(
  () =>
    props.state.settings.allowDelete &&
    deletableSelectedAccounts.value.length > 0 &&
    batchDeleteModal.confirmWord.trim().toUpperCase() === 'DELETE'
)

async function submitBatchDelete() {
  if (!canConfirmBatchDelete.value || batchDeleteModal.submitting) return
  const targets = [...deletableSelectedAccounts.value]
  batchDeleteModal.submitting = true
  try {
    let okCount = 0
    let failCount = 0
    const deletedIds = new Set<number>()
    for (let i = 0; i < targets.length; i += 15) {
      const chunk = targets.slice(i, i + 15)
      const res = await postBatchManageInboxes({
        action: 'delete',
        items: chunk.map((a) => ({
          accountId: a.id,
          confirmEmail: a.email
        }))
      })
      okCount += res.succeeded.length
      failCount += res.failed.length
      for (const id of res.succeeded) deletedIds.add(id)
    }
    selectedIds.value = selectedIds.value.filter((id) => !deletedIds.has(id))
    batchDeleteModal.open = false
    if (failCount > 0) {
      toast.warning(`已删除 ${okCount} 个邮箱，${failCount} 个失败`)
    } else {
      toast.success(`已批量删除 ${okCount} 个邮箱`)
    }
    await emit('refresh')
  } catch (err) {
    handleError(err, '批量删除失败')
  } finally {
    batchDeleteModal.submitting = false
  }
}

// ==========================================
// Single Create Inbox Modal
// ==========================================
const createOpen = ref(false)
const generated = ref('')
const automatic = ref(true)
const prefs = reactive<Preferences>({
  pattern: 'mixed',
  randomLength: 10,
  startsWith: ''
})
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
  if (def && list.includes(def)) return [def, ...list.filter((d) => d !== def)]
  return list
})

function openCreateModal() {
  createForm.prefix = ''
  createForm.domain = inboxDomainOptions.value[0] || ''
  createForm.name = ''
  createForm.group = '手动创建'
  const { pattern, randomLength, startsWith } = props.state.settings
  Object.assign(prefs, { pattern, randomLength, startsWith })
  automatic.value = true
  generated.value = ''
  createOpen.value = true
}

const localPart = computed(() =>
  automatic.value ? generated.value : createForm.prefix.trim().toLowerCase()
)
const previewAddress = computed(() => {
  const prefix = localPart.value || '…'
  const domain =
    createForm.domain.trim() || props.state.settings.defaultDomain || '域名'
  return `${prefix}@${domain}`
})

const conflict = computed(() =>
  existingEmailSet.value.has(previewAddress.value.toLowerCase())
)

async function submitCreateInbox() {
  if (conflict.value || localPart.value.length < 2 || createSubmitting.value) {
    return
  }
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

// ==========================================
// Batch Create Same-Prefix Mailboxes Modal
// ==========================================
type BatchCreateMode = 'domains' | 'sequence' | 'random'
const VALID_PREFIX_RE = /^[a-z0-9_][a-z0-9_.-]*$/i

const batchCreate = reactive<{
  open: boolean
  mode: BatchCreateMode
  prefix: string
  domains: string[]
  domain: string
  startNum: number
  count: number
  pad: number
  suffixPattern: 'mixed' | 'digits' | 'letters'
  suffixLen: number
  randomSamples: string[]
  name: string
  group: string
  submitting: boolean
}>({
  open: false,
  mode: 'sequence',
  prefix: '',
  domains: [],
  domain: '',
  startNum: 1,
  count: 5,
  pad: 2,
  suffixPattern: 'mixed',
  suffixLen: 4,
  randomSamples: [],
  name: '',
  group: '手动创建',
  submitting: false
})

function randomSuffixPool(kind: 'mixed' | 'digits' | 'letters'): string {
  if (kind === 'digits') return '0123456789'
  if (kind === 'letters') return 'abcdefghijklmnopqrstuvwxyz'
  return 'abcdefghijklmnopqrstuvwxyz0123456789'
}

function randomChars(pool: string, len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += pool[bytes[i]! % pool.length]
  }
  return out
}

function regenerateBatchRandomSamples() {
  const count = Math.min(50, Math.max(1, Math.floor(Number(batchCreate.count) || 5)))
  const len = Math.min(32, Math.max(1, Math.floor(Number(batchCreate.suffixLen) || 4)))
  const pool = randomSuffixPool(batchCreate.suffixPattern)
  const set = new Set<string>()
  let guard = 0
  while (set.size < count && guard < count * 20) {
    guard++
    set.add(randomChars(pool, len))
  }
  batchCreate.randomSamples = Array.from(set)
}

watch(
  () => [batchCreate.count, batchCreate.suffixLen, batchCreate.suffixPattern],
  () => {
    if (batchCreate.open && batchCreate.mode === 'random') {
      regenerateBatchRandomSamples()
    }
  }
)

watch(
  () => batchCreate.mode,
  (m) => {
    if (m === 'random' && batchCreate.randomSamples.length === 0) {
      regenerateBatchRandomSamples()
    }
  }
)

function openBatchCreateModal() {
  const doms = inboxDomainOptions.value
  batchCreate.mode = doms.length > 1 ? 'domains' : 'sequence'
  batchCreate.prefix = props.state.settings.startsWith || ''
  batchCreate.domains = [...doms]
  batchCreate.domain = doms[0] || ''
  batchCreate.startNum = 1
  batchCreate.count = 5
  batchCreate.pad = 2
  batchCreate.suffixPattern = 'mixed'
  batchCreate.suffixLen = 4
  batchCreate.name = ''
  batchCreate.group = '手动创建'
  regenerateBatchRandomSamples()
  batchCreate.open = true
}

function fillRandomSamePrefix() {
  try {
    const { pattern, randomLength, startsWith } = props.state.settings
    batchCreate.prefix = generatePrefix({
      pattern: (pattern || 'mixed') as PrefixMode,
      randomLength: Math.max(4, Number(randomLength) || 8),
      startsWith: startsWith || ''
    })
  } catch {
    batchCreate.prefix = randomChars('abcdefghijklmnopqrstuvwxyz0123456789', 8)
  }
}

function toggleBatchDomain(d: string) {
  const idx = batchCreate.domains.indexOf(d)
  if (idx >= 0) batchCreate.domains.splice(idx, 1)
  else batchCreate.domains.push(d)
}

const batchCandidates = computed<
  { prefix: string; domain: string; email: string; exists: boolean }[]
>(() => {
  const base = batchCreate.prefix.trim().toLowerCase()
  if (!base) return []

  if (batchCreate.mode === 'domains') {
    if (base.length < 2 || base.length > 64 || !VALID_PREFIX_RE.test(base)) {
      return []
    }
    return batchCreate.domains
      .filter(Boolean)
      .map((d) => {
        const dom = d.trim().toLowerCase()
        const email = `${base}@${dom}`
        return {
          prefix: base,
          domain: dom,
          email,
          exists: existingEmailSet.value.has(email)
        }
      })
  }

  const dom = (
    batchCreate.domain.trim() ||
    props.state.settings.defaultDomain ||
    ''
  ).toLowerCase()
  if (!dom) return []
  const count = Math.min(
    50,
    Math.max(1, Math.floor(Number(batchCreate.count) || 1))
  )

  if (batchCreate.mode === 'sequence') {
    const start = Math.max(0, Math.floor(Number(batchCreate.startNum) || 0))
    const pad = Math.max(0, Math.floor(Number(batchCreate.pad) || 0))
    const out: {
      prefix: string
      domain: string
      email: string
      exists: boolean
    }[] = []
    for (let i = 0; i < count; i++) {
      const numStr =
        pad > 0 ? String(start + i).padStart(pad, '0') : String(start + i)
      const fullPrefix = `${base}${numStr}`
      if (
        fullPrefix.length < 2 ||
        fullPrefix.length > 64 ||
        !VALID_PREFIX_RE.test(fullPrefix)
      ) {
        continue
      }
      const email = `${fullPrefix}@${dom}`
      out.push({
        prefix: fullPrefix,
        domain: dom,
        email,
        exists: existingEmailSet.value.has(email)
      })
    }
    return out
  }

  // random suffix mode
  const out: {
    prefix: string
    domain: string
    email: string
    exists: boolean
  }[] = []
  for (const suf of batchCreate.randomSamples.slice(0, count)) {
    const fullPrefix = `${base}${suf}`
    if (
      fullPrefix.length < 2 ||
      fullPrefix.length > 64 ||
      !VALID_PREFIX_RE.test(fullPrefix)
    ) {
      continue
    }
    const email = `${fullPrefix}@${dom}`
    out.push({
      prefix: fullPrefix,
      domain: dom,
      email,
      exists: existingEmailSet.value.has(email)
    })
  }
  return out
})

const batchValidItems = computed<BatchCreateInboxItem[]>(() =>
  batchCandidates.value
    .filter((c) => !c.exists)
    .map(({ prefix, domain }) => ({ prefix, domain }))
)

const batchSkippedCount = computed(
  () => batchCandidates.value.filter((c) => c.exists).length
)

const batchPrefixError = computed(() => {
  const base = batchCreate.prefix.trim()
  if (!base) return ''
  if (!VALID_PREFIX_RE.test(base)) {
    return '前缀仅支持字母、数字、下划线、点与连字符，且须以字母/数字/下划线开头'
  }
  if (batchCreate.mode === 'domains' && base.length < 2) {
    return '前缀至少 2 位'
  }
  if (base.length > 64) return '前缀最多 64 位'
  return ''
})

const remainingCreateQuota = computed(() => {
  const limit = Number(props.state.settings.createLimit ?? 0)
  const used = Number(props.state.stats.created ?? 0)
  return Math.max(0, limit - used)
})

async function submitBatchCreate() {
  const items = batchValidItems.value
  if (items.length === 0 || batchCreate.submitting) return
  batchCreate.submitting = true
  try {
    let createdEmails: string[] = []
    let failedItems: { prefix: string; domain: string; error: string }[] = []

    for (let i = 0; i < items.length; i += 15) {
      const chunk = items.slice(i, i + 15)
      const res = await postBatchCreateInboxes({
        items: chunk,
        name: batchCreate.name,
        group: batchCreate.group
      })
      createdEmails = createdEmails.concat(res.created.map((c) => c.email))
      failedItems = failedItems.concat(res.failed)
    }

    batchCreate.open = false
    clearFilters()
    if (failedItems.length > 0) {
      toast.warning(
        `已创建 ${createdEmails.length} 个，失败 ${failedItems.length} 个（${failedItems[0]!.error}）`
      )
    } else {
      toast.success(`已批量创建 ${createdEmails.length} 个邮箱`)
    }
    await emit('refresh')
  } catch (err) {
    handleError(err, '批量创建邮箱失败')
  } finally {
    batchCreate.submitting = false
  }
}

// ==========================================
// Single Rename / Group Modal
// ==========================================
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
  const val = editModal.value.trim()
  if (editModal.mode === 'rename' && !val) {
    toast.warning('请输入新名称')
    return
  }
  editModal.submitting = true
  try {
    if (editModal.mode === 'rename') {
      await postManageInbox({
        action: 'rename',
        accountId: editModal.account.id,
        name: val
      })
      toast.success('邮箱名称已更新')
    } else {
      await postManageInbox({
        action: 'group',
        accountId: editModal.account.id,
        group: val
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

// ==========================================
// Single Delete Modal
// ==========================================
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
    const id = deleteModal.account.id
    await postManageInbox({
      action: 'delete',
      accountId: id,
      confirmEmail: deleteModal.confirmEmail.trim()
    })
    const deletedEmail = deleteModal.account.email
    selectedIds.value = selectedIds.value.filter((x) => x !== id)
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

      <div class="toolbar-actions">
        <button type="button" class="btn" @click="openBatchCreateModal">
          <Layers :size="15" />
          <span>批量创建</span>
        </button>
        <button type="button" class="btn btn-primary" @click="openCreateModal">
          <Plus :size="15" />
          <span>创建邮箱</span>
        </button>
      </div>
    </div>

    <div class="filters">
      <select v-model="channel" class="select" aria-label="按创建方式筛选">
        <option value="">全部创建方式</option>
        <option value="manual">手动创建</option>
        <option value="api">API 创建</option>
        <option value="mcp">MCP 创建</option>
      </select>
      <select v-model="sourceFilter" class="select" aria-label="按创建客户端筛选">
        <option value="">全部创建来源</option>
        <option v-for="item in sources" :key="item.value" :value="item.value">
          {{ item.label }}
        </option>
      </select>
      <select
        v-model="callerFilter"
        class="select"
        aria-label="按调用客户端筛选"
        title="近 30 天成功操作过该邮箱的客户端"
      >
        <option value="">调用客户端 · 近 30 天</option>
        <option v-for="caller in callers" :key="caller.value" :value="caller.value">
          {{ caller.label }}
        </option>
      </select>
      <select v-model="domainFilter" class="select mono" aria-label="按邮箱后缀筛选">
        <option value="">全部邮箱后缀</option>
        <option v-for="s in suffixes" :key="s" :value="s">@{{ s }}</option>
      </select>
      <span class="field-hint">匹配 {{ filteredAccounts.length }} / {{ counts.all }}</span>
      <button
        v-if="filteredAccounts.length > 0"
        type="button"
        class="btn btn-ghost btn-sm mobile-select-btn"
        @click="toggleSelectAllFiltered"
      >
        {{ allFilteredSelected ? '取消全选' : '全选当前' }}
      </button>
      <button type="button" class="btn btn-ghost btn-sm" @click="clearFilters">
        重置筛选
      </button>
    </div>

    <!-- Batch Management Action Bar -->
    <div v-if="selectedAccounts.length > 0" class="card batch-bar">
      <div class="batch-bar-left">
        <span class="badge badge-accent num">
          已选 {{ selectedAccounts.length }} 个
        </span>
        <button
          v-if="!allFilteredSelected && filteredAccounts.length > 0"
          type="button"
          class="btn btn-ghost btn-sm"
          @click="selectAllFiltered"
        >
          全选当前 ({{ filteredAccounts.length }})
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          @click="clearSelection"
        >
          <X :size="13" />
          <span>取消选择</span>
        </button>
      </div>

      <div class="batch-bar-actions">
        <button type="button" class="btn btn-sm" @click="copySelectedEmails">
          <Copy :size="13" />
          <span>复制地址</span>
        </button>
        <button
          type="button"
          class="btn btn-sm"
          @click="openBatchManageModal('group')"
        >
          <FolderEdit :size="13" />
          <span>批量分组</span>
        </button>
        <button
          type="button"
          class="btn btn-sm"
          @click="openBatchManageModal('rename')"
        >
          <Pencil :size="13" />
          <span>批量改名</span>
        </button>
        <button
          type="button"
          class="btn btn-danger-ghost btn-sm"
          :disabled="
            !state.settings.allowDelete ||
            deletableSelectedAccounts.length === 0
          "
          :title="
            !state.settings.allowDelete
              ? '请先在系统设置中开启删除权限'
              : deletableSelectedAccounts.length === 0
                ? '主账号不可删除'
                : '批量删除已选非主邮箱'
          "
          @click="openBatchDeleteModal"
        >
          <Trash2 :size="13" />
          <span>批量删除</span>
        </button>
      </div>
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
              ? '点击右上角「创建邮箱」或「批量创建」新建托管邮箱地址。'
              : '尝试调整搜索关键词或切换筛选条件。'
          }}
        </div>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>
                <label class="th-check-label">
                  <input
                    type="checkbox"
                    :checked="allFilteredSelected"
                    :indeterminate.prop="someFilteredSelected"
                    aria-label="全选当前列表"
                    @change="toggleSelectAllFiltered"
                  />
                  <span>邮箱地址</span>
                </label>
              </th>
              <th>名称</th>
              <th>分组</th>
              <th>未读</th>
              <th style="text-align: right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="acc in filteredAccounts"
              :key="acc.id"
              :class="{ 'row-selected': selectedSet.has(acc.id) }"
            >
              <td>
                <div class="email-row-wrap">
                  <input
                    type="checkbox"
                    class="row-check"
                    :checked="selectedSet.has(acc.id)"
                    :aria-label="`选择邮箱 ${acc.email}`"
                    @change="toggleSelectOne(acc.id)"
                  />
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
                      <span
                        v-if="!acc.primary"
                        class="badge source-label"
                        :title="acc.sourceName"
                      >
                        {{ acc.sourceName }}
                      </span>
                      <span
                        v-if="channelOf(acc) === 'api'"
                        class="badge badge-accent"
                      >
                        API 创建
                      </span>
                      <span v-if="acc.managed" class="badge badge-success">
                        MCP 托管
                      </span>
                    </div>
                  </div>
                </div>
              </td>
              <td data-title="名称">{{ acc.name || '—' }}</td>
              <td data-title="分组">
                <span v-if="acc.group" class="badge">{{ acc.group }}</span>
                <span v-else class="muted-text">未分组</span>
              </td>
              <td class="num" data-title="未读">
                <span v-if="acc.unread > 0" class="badge badge-info">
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
                    :title="
                      acc.primary
                        ? '主账号地址不可删除'
                        : !state.settings.allowDelete
                          ? '请在系统设置中开启删除权限'
                          : '删除邮箱'
                    "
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

    <datalist id="existing-group-options">
      <option v-for="g in existingGroups" :key="g" :value="g" />
    </datalist>

    <!-- Single Create Inbox Modal -->
    <BaseModal
      :open="createOpen"
      title="创建新邮箱"
      subtitle="单次创建地址，默认偏好可在系统设置中保存"
      @close="createOpen = false"
    >
      <form
        id="create-inbox-form"
        class="modal-form"
        @submit.prevent="submitCreateInbox"
      >
        <div class="segmented">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: automatic }"
            @click="automatic = true"
          >
            按偏好生成
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: !automatic }"
            @click="automatic = false"
          >
            手动输入
          </button>
        </div>
        <PrefixRules
          v-if="automatic"
          v-model:pattern="prefs.pattern"
          v-model:length="prefs.randomLength"
          v-model:starts-with="prefs.startsWith"
          @preview="generated = $event"
        />
        <div class="address-preview">
          <span class="preview-label">地址预览</span>
          <code class="mono preview-value">{{ previewAddress }}</code>
          <span v-if="conflict" role="alert" class="field-hint danger-hint">
            此地址已存在，请更换前缀。
          </span>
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
              minlength="2"
              maxlength="64"
              required
              placeholder="2–64 位"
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
              placeholder="例如 example.org"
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
              maxlength="30"
              placeholder="收件人可见"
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
          :disabled="createSubmitting || conflict || localPart.length < 2"
        >
          <Loader2 v-if="createSubmitting" :size="14" class="spin" />
          <span>{{ createSubmitting ? '创建中...' : '确认创建' }}</span>
        </button>
      </template>
    </BaseModal>

    <!-- Batch Create Same-Prefix Mailboxes Modal -->
    <BaseModal
      :open="batchCreate.open"
      title="批量创建同前缀邮箱"
      width="md"
      :closable="!batchCreate.submitting"
      @close="batchCreate.open = false"
    >
      <form
        id="batch-create-form"
        class="modal-form"
        @submit.prevent="submitBatchCreate"
      >
        <div class="segmented batch-mode-tabs" role="tablist" aria-label="批量创建方式">
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: batchCreate.mode === 'domains' }"
            @click="batchCreate.mode = 'domains'"
          >
            多域名同前缀
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: batchCreate.mode === 'sequence' }"
            @click="batchCreate.mode = 'sequence'"
          >
            同前缀 + 序号
          </button>
          <button
            type="button"
            class="segmented-btn"
            :class="{ active: batchCreate.mode === 'random' }"
            @click="batchCreate.mode = 'random'"
          >
            同前缀 + 随机后缀
          </button>
        </div>

        <!-- Mode 1: Same prefix across multiple domains -->
        <template v-if="batchCreate.mode === 'domains'">
          <div class="field">
            <div class="label-row">
              <label class="field-label" for="batch-same-prefix">邮箱前缀</label>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                @click="fillRandomSamePrefix"
              >
                <RefreshCw :size="12" />
                <span>随机生成</span>
              </button>
            </div>
            <input
              id="batch-same-prefix"
              v-model="batchCreate.prefix"
              type="text"
              class="input mono"
              autocomplete="off"
              minlength="2"
              maxlength="64"
              required
              placeholder="例如 service（将在所选域名下创建同名邮箱）"
            />
            <span v-if="batchPrefixError" class="field-hint danger-hint">
              {{ batchPrefixError }}
            </span>
          </div>

          <div class="field">
            <div class="label-row">
              <label class="field-label">
                选择域名（已选 {{ batchCreate.domains.length }} / {{ inboxDomainOptions.length }}）
              </label>
              <div class="inline-btns">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="batchCreate.domains = [...inboxDomainOptions]"
                >
                  全选
                </button>
                <button
                  v-if="batchCreate.domains.length > 0"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="batchCreate.domains = []"
                >
                  清空
                </button>
              </div>
            </div>

            <div class="domain-check-grid">
              <label
                v-for="d in inboxDomainOptions"
                :key="d"
                class="domain-check-item"
                :class="{ checked: batchCreate.domains.includes(d) }"
              >
                <input
                  type="checkbox"
                  :checked="batchCreate.domains.includes(d)"
                  @change="toggleBatchDomain(d)"
                />
                <span class="mono truncate">@{{ d }}</span>
              </label>
            </div>
          </div>
        </template>

        <!-- Mode 2: Same prefix + sequential number -->
        <template v-else-if="batchCreate.mode === 'sequence'">
          <div class="form-row-2">
            <div class="field">
              <label class="field-label" for="batch-seq-prefix">共同前缀</label>
              <input
                id="batch-seq-prefix"
                v-model="batchCreate.prefix"
                type="text"
                class="input mono"
                autocomplete="off"
                maxlength="60"
                required
                placeholder="例如 team 或 team-"
              />
            </div>

            <div class="field">
              <label class="field-label" for="batch-seq-domain">域名</label>
              <select
                id="batch-seq-domain"
                v-model="batchCreate.domain"
                class="select mono"
              >
                <option v-for="d in inboxDomainOptions" :key="d" :value="d">
                  {{ d }}
                </option>
              </select>
            </div>
          </div>

          <span v-if="batchPrefixError" class="field-hint danger-hint">
            {{ batchPrefixError }}
          </span>

          <div class="form-row-3">
            <div class="field">
              <label class="field-label" for="batch-seq-count">创建数量</label>
              <input
                id="batch-seq-count"
                v-model.number="batchCreate.count"
                type="number"
                min="1"
                max="50"
                class="input num"
                required
              />
            </div>

            <div class="field">
              <label class="field-label" for="batch-seq-start">起始序号</label>
              <input
                id="batch-seq-start"
                v-model.number="batchCreate.startNum"
                type="number"
                min="0"
                max="9999"
                class="input num"
                required
              />
            </div>

            <div class="field">
              <label class="field-label" for="batch-seq-pad">序号位数</label>
              <select
                id="batch-seq-pad"
                v-model.number="batchCreate.pad"
                class="select"
              >
                <option :value="2">两位 (01, 02)</option>
                <option :value="0">不补零 (1, 2)</option>
                <option :value="3">三位 (001, 002)</option>
              </select>
            </div>
          </div>
        </template>

        <!-- Mode 3: Same prefix + random suffix -->
        <template v-else>
          <div class="form-row-2">
            <div class="field">
              <label class="field-label" for="batch-rnd-prefix">共同前缀</label>
              <input
                id="batch-rnd-prefix"
                v-model="batchCreate.prefix"
                type="text"
                class="input mono"
                autocomplete="off"
                maxlength="60"
                required
                placeholder="例如 vip 或 proj_"
              />
            </div>

            <div class="field">
              <label class="field-label" for="batch-rnd-domain">域名</label>
              <select
                id="batch-rnd-domain"
                v-model="batchCreate.domain"
                class="select mono"
              >
                <option v-for="d in inboxDomainOptions" :key="d" :value="d">
                  {{ d }}
                </option>
              </select>
            </div>
          </div>

          <span v-if="batchPrefixError" class="field-hint danger-hint">
            {{ batchPrefixError }}
          </span>

          <div class="form-row-3">
            <div class="field">
              <label class="field-label" for="batch-rnd-count">创建数量</label>
              <input
                id="batch-rnd-count"
                v-model.number="batchCreate.count"
                type="number"
                min="1"
                max="50"
                class="input num"
                required
              />
            </div>

            <div class="field">
              <label class="field-label" for="batch-rnd-kind">后缀字符</label>
              <select
                id="batch-rnd-kind"
                v-model="batchCreate.suffixPattern"
                class="select"
              >
                <option value="mixed">字母 + 数字</option>
                <option value="digits">纯数字</option>
                <option value="letters">纯字母</option>
              </select>
            </div>

            <div class="field">
              <label class="field-label" for="batch-rnd-len">后缀长度</label>
              <input
                id="batch-rnd-len"
                v-model.number="batchCreate.suffixLen"
                type="number"
                min="1"
                max="32"
                class="input num"
                required
              />
            </div>
          </div>
        </template>

        <!-- Shared optional name & group -->
        <div class="form-row-2">
          <div class="field">
            <label class="field-label" for="batch-inbox-name">发件显示名（可选）</label>
            <input
              id="batch-inbox-name"
              v-model="batchCreate.name"
              type="text"
              class="input"
              maxlength="30"
              placeholder="收件人可见"
            />
          </div>

          <div class="field">
            <label class="field-label" for="batch-inbox-group">所属分组（可选）</label>
            <input
              id="batch-inbox-group"
              v-model="batchCreate.group"
              type="text"
              class="input"
              list="existing-group-options"
              placeholder="例如 手动创建"
            />
          </div>
        </div>

        <!-- Batch Preview -->
        <div class="batch-preview-box">
          <div class="label-row">
            <span class="preview-label">
              将创建 {{ batchValidItems.length }} 个邮箱
              <template v-if="batchSkippedCount > 0">
                （自动跳过已存在 {{ batchSkippedCount }} 个）
              </template>
              · 今日剩余额度 {{ remainingCreateQuota }}
            </span>
            <button
              v-if="batchCreate.mode === 'random'"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="regenerateBatchRandomSamples"
            >
              <RefreshCw :size="12" />
              <span>换一批</span>
            </button>
          </div>

          <div v-if="batchCandidates.length === 0" class="muted-text" style="font-size: 12.5px">
            输入前缀后显示待创建地址预览
          </div>

          <div v-else class="preview-chips">
            <span
              v-for="item in batchCandidates"
              :key="item.email"
              class="badge mono"
              :class="item.exists ? 'badge-warning chip-strike' : 'badge-accent'"
              :title="item.exists ? '该地址已存在，将自动跳过' : item.email"
            >
              {{ item.email }}
            </span>
          </div>
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="batchCreate.submitting"
          @click="batchCreate.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="batch-create-form"
          class="btn btn-primary"
          :disabled="
            batchCreate.submitting ||
            batchValidItems.length === 0 ||
            Boolean(batchPrefixError)
          "
        >
          <Loader2 v-if="batchCreate.submitting" :size="14" class="spin" />
          <span>
            {{
              batchCreate.submitting
                ? '批量创建中...'
                : `确认创建 (${batchValidItems.length})`
            }}
          </span>
        </button>
      </template>
    </BaseModal>

    <!-- Batch Group / Rename Modal -->
    <BaseModal
      :open="batchManageModal.open"
      :title="
        batchManageModal.mode === 'group' ? '批量设置分组' : '批量修改显示名'
      "
      :subtitle="`已选 ${selectedAccounts.length} 个邮箱`"
      width="sm"
      :closable="!batchManageModal.submitting"
      @close="batchManageModal.open = false"
    >
      <form
        id="batch-manage-form"
        class="modal-form"
        @submit.prevent="submitBatchManage"
      >
        <div class="field">
          <label class="field-label" for="batch-manage-input">
            {{ batchManageModal.mode === 'group' ? '目标分组' : '统一发件显示名' }}
          </label>
          <input
            id="batch-manage-input"
            v-model="batchManageModal.value"
            type="text"
            class="input"
            :maxlength="batchManageModal.mode === 'rename' ? 30 : 64"
            :required="batchManageModal.mode === 'rename'"
            :list="
              batchManageModal.mode === 'group'
                ? 'existing-group-options'
                : undefined
            "
            :placeholder="
              batchManageModal.mode === 'group'
                ? '输入分组名，留空则移出分组'
                : '输入 1–30 位显示名称'
            "
          />
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="batchManageModal.submitting"
          @click="batchManageModal.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="batch-manage-form"
          class="btn btn-primary"
          :disabled="
            batchManageModal.submitting ||
            (batchManageModal.mode === 'rename' &&
              !batchManageModal.value.trim())
          "
        >
          <Loader2 v-if="batchManageModal.submitting" :size="14" class="spin" />
          <span>保存</span>
        </button>
      </template>
    </BaseModal>

    <!-- Batch Delete Modal -->
    <BaseModal
      :open="batchDeleteModal.open"
      title="批量删除邮箱"
      :subtitle="`将删除 ${deletableSelectedAccounts.length} 个非主邮箱`"
      width="sm"
      :closable="!batchDeleteModal.submitting"
      @close="batchDeleteModal.open = false"
    >
      <div class="callout callout-danger">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          删除后地址无法通过 MCP 恢复。
          <template
            v-if="selectedAccounts.length > deletableSelectedAccounts.length"
          >
            主账号已自动排除。
          </template>
        </div>
      </div>

      <div class="preview-chips">
        <span
          v-for="acc in deletableSelectedAccounts.slice(0, 8)"
          :key="acc.id"
          class="badge mono"
        >
          {{ acc.email }}
        </span>
        <span v-if="deletableSelectedAccounts.length > 8" class="badge">
          等 {{ deletableSelectedAccounts.length }} 个
        </span>
      </div>

      <form
        id="batch-delete-form"
        class="modal-form"
        @submit.prevent="submitBatchDelete"
      >
        <div class="field">
          <label class="field-label" for="batch-delete-confirm">
            输入 <code class="mono">DELETE</code> 确认删除
          </label>
          <input
            id="batch-delete-confirm"
            v-model="batchDeleteModal.confirmWord"
            type="text"
            class="input mono"
            autocomplete="off"
            spellcheck="false"
            placeholder="DELETE"
          />
        </div>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn"
          :disabled="batchDeleteModal.submitting"
          @click="batchDeleteModal.open = false"
        >
          取消
        </button>
        <button
          type="submit"
          form="batch-delete-form"
          class="btn btn-danger"
          :disabled="!canConfirmBatchDelete || batchDeleteModal.submitting"
        >
          <Loader2 v-if="batchDeleteModal.submitting" :size="14" class="spin" />
          <span>
            {{
              batchDeleteModal.submitting
                ? '删除中...'
                : `确认删除 (${deletableSelectedAccounts.length})`
            }}
          </span>
        </button>
      </template>
    </BaseModal>

    <!-- Single Rename / Group Modal -->
    <BaseModal
      :open="editModal.open"
      :title="editModal.mode === 'rename' ? '重命名邮箱' : '调整邮箱分组'"
      :subtitle="editModal.account?.email"
      width="sm"
      @close="editModal.open = false"
    >
      <form
        id="edit-inbox-form"
        class="modal-form"
        @submit.prevent="submitEditModal"
      >
        <div class="field">
          <label class="field-label" for="edit-inbox-val">
            {{ editModal.mode === 'rename' ? '新名称' : '分组名称' }}
          </label>
          <input
            id="edit-inbox-val"
            v-model="editModal.value"
            type="text"
            class="input"
            :maxlength="editModal.mode === 'rename' ? 30 : 64"
            :required="editModal.mode === 'rename'"
            :list="
              editModal.mode === 'group' ? 'existing-group-options' : undefined
            "
            :placeholder="
              editModal.mode === 'rename'
                ? '输入 1–30 位显示名称'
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
          :disabled="
            editModal.submitting ||
            (editModal.mode === 'rename' && !editModal.value.trim())
          "
        >
          <Loader2 v-if="editModal.submitting" :size="14" class="spin" />
          <span>保存</span>
        </button>
      </template>
    </BaseModal>

    <!-- Single Strict Delete Confirmation Modal -->
    <BaseModal
      :open="deleteModal.open"
      title="确认删除邮箱"
      subtitle="该操作不可撤销，请核对目标邮箱地址"
      width="sm"
      @close="deleteModal.open = false"
    >
      <div class="callout callout-danger">
        <AlertTriangle :size="17" class="callout-icon" />
        <div>
          即将停用邮箱 <strong class="mono">{{ deleteModal.account?.email }}</strong>，MCP 无法自动恢复该地址。
        </div>
      </div>

      <form
        id="delete-inbox-form"
        class="modal-form"
        @submit.prevent="submitDelete"
      >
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

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filters {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.filters .select {
  width: min(215px, 100%);
  min-width: 0;
}

.mobile-select-btn {
  display: none;
}

.batch-bar {
  padding: 10px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  background: var(--accent-soft);
  border-color: var(--accent-border);
}

.batch-bar-left,
.batch-bar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.th-check-label {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.th-check-label input[type='checkbox'],
.row-check {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
}

.email-row-wrap {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.row-check {
  margin-top: 3px;
}

.row-selected {
  background: var(--bg-active);
}

.source-label {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: inline-block;
}

.group-select {
  max-width: 220px;
  width: auto;
  min-width: 120px;
}

.email-cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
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
  max-width: 100%;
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

.batch-mode-tabs {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.batch-mode-tabs .segmented-btn {
  justify-content: center;
}

.label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-btns {
  display: flex;
  align-items: center;
  gap: 4px;
}

.form-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.form-row-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.domain-check-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  max-height: 150px;
  overflow-y: auto;
}

.domain-check-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  cursor: pointer;
  font-size: 13px;
}

.domain-check-item.checked {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.domain-check-item input[type='checkbox'] {
  accent-color: var(--accent);
  flex-shrink: 0;
}

.address-preview,
.batch-preview-box {
  padding: 10px 13px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preview-label {
  font-size: 12px;
  color: var(--text-muted);
}

.preview-value {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  word-break: break-all;
}

.preview-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  max-height: 130px;
  overflow-y: auto;
}

.chip-strike {
  text-decoration: line-through;
  opacity: 0.75;
}

.danger-hint {
  color: var(--danger);
}

@media (max-width: 780px) {
  .toolbar-group {
    width: 100%;
    min-width: 0;
  }
  .toolbar-group .search-box {
    flex: 1 1 100%;
    min-width: 0;
    max-width: none;
  }
  .toolbar-group .segmented {
    flex: 1 1 auto;
    justify-content: space-evenly;
  }
  .toolbar-group .group-select {
    flex: 1;
    min-width: 110px;
    max-width: 100%;
  }
  .toolbar-actions {
    width: 100%;
  }
  .toolbar-actions > .btn {
    flex: 1;
  }
  .mobile-select-btn {
    display: inline-flex;
  }
  .data-table,
  .data-table tbody {
    display: block;
  }
  .data-table thead {
    display: none;
  }
  .data-table tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) auto;
    gap: 10px;
    padding: 14px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .data-table tr:last-child {
    border: 0;
  }
  .data-table td {
    padding: 0;
    border: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .data-table td:first-child,
  .data-table td:last-child {
    grid-column: 1 / -1;
  }
  .data-table td[data-title]::before {
    content: attr(data-title);
    display: block;
    color: var(--text-muted);
    font-size: 12px;
    margin-bottom: 3px;
  }
  .actions-cell {
    justify-content: flex-start;
    flex-wrap: wrap;
  }
}

@media (max-width: 600px) {
  .filters .select {
    flex: 1 1 43%;
  }
  .filters .field-hint {
    flex-basis: 100%;
  }
  .form-row-2,
  .form-row-3,
  .domain-check-grid,
  .batch-mode-tabs {
    grid-template-columns: 1fr;
  }
}
</style>
