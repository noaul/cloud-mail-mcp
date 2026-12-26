<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  Loader2,
  RotateCcw,
  Save,
  ShieldCheck
} from 'lucide-vue-next'
import PrefixRules from '../components/PrefixRules.vue'
import { problem } from '../../../src/prefix'
import type { AppState, Settings } from '../types'
import { ApiError, postSettings } from '../api'
import { useToast } from '../composables/useToast'

const props = defineProps<{
  state: AppState
}>()

const emit = defineEmits<{
  (e: 'refresh'): Promise<void>
  (e: 'unauthorized'): void
}>()

const toast = useToast()

const form = reactive<Settings>({
  enabled: props.state.settings.enabled,
  allowDelete: props.state.settings.allowDelete,
  defaultDomain: props.state.settings.defaultDomain,
  pattern: props.state.settings.pattern,
  startsWith: props.state.settings.startsWith,
  randomLength: props.state.settings.randomLength,
  createLimit: props.state.settings.createLimit,
  sendLimit: props.state.settings.sendLimit
})

const saving = ref(false)

function syncFromProps(s: Settings) {
  form.enabled = Boolean(s.enabled)
  form.allowDelete = Boolean(s.allowDelete)
  form.defaultDomain = s.defaultDomain || ''
  form.pattern = s.pattern
  form.startsWith = s.startsWith
  form.randomLength = Number(s.randomLength ?? 10)
  form.createLimit = Number(s.createLimit ?? 0)
  form.sendLimit = Number(s.sendLimit ?? 0)
}

watch(
  () => props.state.settings,
  (next) => {
    syncFromProps(next)
  },
  { deep: true }
)

const domainOptions = computed(() => {
  const list = [...props.state.domains]
  if (form.defaultDomain && !list.includes(form.defaultDomain)) {
    list.unshift(form.defaultDomain)
  }
  return list
})

const isDirty = computed(() => {
  const s = props.state.settings
  return (
    form.enabled !== Boolean(s.enabled) ||
    form.allowDelete !== Boolean(s.allowDelete) ||
    form.defaultDomain !== (s.defaultDomain || '') ||
    form.pattern !== s.pattern || form.startsWith !== s.startsWith ||
    Number(form.randomLength) !== Number(s.randomLength) ||
    Number(form.createLimit) !== Number(s.createLimit) ||
    Number(form.sendLimit) !== Number(s.sendLimit)
  )
})

function resetForm() {
  syncFromProps(props.state.settings)
}

async function handleSave() {
  const randomLength = Math.floor(Number(form.randomLength))
  const createLimit = Math.floor(Number(form.createLimit))
  const sendLimit = Math.floor(Number(form.sendLimit))

  const error = problem(form)
  if (error) {
    toast.warning(error)
    return
  }
  if (!Number.isFinite(createLimit) || createLimit < 0) {
    toast.warning('创建邮箱限额不能为负数')
    return
  }
  if (!Number.isFinite(sendLimit) || sendLimit < 0) {
    toast.warning('发件限额不能为负数')
    return
  }

  saving.value = true
  try {
    const payload: Settings = {
      enabled: Boolean(form.enabled),
      allowDelete: Boolean(form.allowDelete),
      defaultDomain: form.defaultDomain.trim(),
      randomLength,
      pattern: form.pattern,
      startsWith: form.startsWith,
      createLimit,
      sendLimit
    }
    await postSettings(payload)
    toast.success('设置已保存并立即生效')
    await emit('refresh')
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        emit('unauthorized')
        return
      }
      toast.error(err.message)
    } else {
      toast.error('保存设置失败')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="settings-view" @submit.prevent="handleSave">
    <!-- Service switches -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">服务与安全开关</h2>
          <p class="card-subtitle">控制 MCP 和 REST API 总开关及高危删除操作全局策略</p>
        </div>
      </div>

      <div class="switch-rows">
        <div class="switch-row">
          <div class="switch-info">
            <div class="switch-title">启用 MCP 和 REST API 服务</div>
            <div class="switch-desc">
              关闭后暂停所有外部 MCP 和 REST API 请求，管理员仍可登录管理台。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            :aria-checked="form.enabled"
            aria-label="启用 MCP 和 REST API 服务"
            @click="form.enabled = !form.enabled"
          />
        </div>

        <div class="switch-row">
          <div class="switch-info">
            <div class="switch-title-line">
              <span class="switch-title">允许删除邮箱（全局开关）</span>
              <span
                class="badge"
                :class="form.allowDelete ? 'badge-danger' : 'badge-success'"
              >
                <AlertTriangle v-if="form.allowDelete" :size="11" />
                <ShieldCheck v-else :size="11" />
                {{ form.allowDelete ? '已开启' : '默认关闭' }}
              </span>
            </div>
            <div class="switch-desc">
              采用双重授权防误删机制：仅当此全局开关开启，且客户端被单独授予
              <code class="mono">delete</code>
              权限时才允许删除非主邮箱；主账号邮箱始终禁止删除。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            class="switch danger"
            :aria-checked="form.allowDelete"
            aria-label="允许删除邮箱"
            @click="form.allowDelete = !form.allowDelete"
          />
        </div>
      </div>
    </section>

    <!-- Inbox generation & limits -->
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">创建策略与频率配额</h2>
          <p class="card-subtitle">配置默认域名和每日操作额度</p>
        </div>
      </div>

      <div class="card-body">
        <div class="settings-grid">
          <div class="field">
            <label class="field-label" for="setting-domain">默认域名</label>
            <select
              v-if="domainOptions.length > 0"
              id="setting-domain"
              v-model="form.defaultDomain"
              class="select mono"
            >
              <option value="">自动选择第一个域名</option>
              <option v-for="d in domainOptions" :key="d" :value="d">
                {{ d }}
              </option>
            </select>
            <input
              v-else
              id="setting-domain"
              v-model="form.defaultDomain"
              type="text"
              class="input mono"
              placeholder="例如 example.org"
            />
            <span class="field-hint">
              客户端未指定域名时默认使用的收件域名。
            </span>
          </div>

          <div class="field">
            <label class="field-label" for="setting-create-limit">创建邮箱限额</label>
            <input
              id="setting-create-limit"
              v-model.number="form.createLimit"
              type="number"
              min="0"
              step="1"
              class="input num"
            />
            <span class="field-hint">
              每日按 UTC 重置，0 表示停止创建。
            </span>
          </div>

          <div class="field">
            <label class="field-label" for="setting-send-limit">发件限额</label>
            <input
              id="setting-send-limit"
              v-model.number="form.sendLimit"
              type="number"
              min="0"
              step="1"
              class="input num"
            />
            <span class="field-hint">
              每日按 UTC 重置，按发送请求次数计算，0 表示停止提交。
            </span>
          </div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">默认前缀偏好</h2>
          <p class="card-subtitle">管理台、MCP 和 REST API 创建地址时共用。单次创建可临时更改。</p>
        </div>
      </div>
      <div class="card-body">
        <PrefixRules v-model:pattern="form.pattern" v-model:length="form.randomLength" v-model:starts-with="form.startsWith" />
      </div>
    </section>

    <!-- Sticky-like action footer -->
    <div class="card save-bar">
      <div class="save-bar-status">
        <span v-if="isDirty" class="badge badge-warning">有未保存的修改</span>
        <span v-else class="saved-hint">当前配置与服务端一致</span>
      </div>
      <div class="save-bar-actions">
        <button
          type="button"
          class="btn"
          :disabled="!isDirty || saving"
          @click="resetForm"
        >
          <RotateCcw :size="14" />
          <span>还原</span>
        </button>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="!isDirty || saving"
        >
          <Loader2 v-if="saving" :size="14" class="spin" />
          <Save v-else :size="14" />
          <span>{{ saving ? '保存中...' : '保存设置' }}</span>
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.settings-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.switch-rows {
  display: flex;
  flex-direction: column;
}

.switch-row {
  padding: 16px 18px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
}

.switch-row:last-child {
  border-bottom: none;
}

.switch-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 680px;
}

.switch-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.switch-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.switch-desc {
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.55;
}

.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.save-bar {
  padding: 14px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.saved-hint {
  font-size: 12.5px;
  color: var(--text-muted);
}

.save-bar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 680px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
