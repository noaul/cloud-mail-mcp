<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Loader2,
  Moon,
  ShieldCheck,
  Sun
} from 'lucide-vue-next'
import BrandMark from '../components/BrandMark.vue'
import { ApiError, postLoginToken } from '../api'
import { useTheme } from '../composables/useTheme'
import { useToast } from '../composables/useToast'
import { buildAdminLoginUrl } from '../utils/format'

const emit = defineEmits<{
  (e: 'authenticated'): void
}>()

const { theme, toggleTheme } = useTheme()
const toast = useToast()

const showFallback = ref(false)
const tokenInput = ref('')
const submitting = ref(false)
const errorMsg = ref('')

const adminLoginHref = computed(() => buildAdminLoginUrl())

function goAdminLogin() {
  window.location.assign(adminLoginHref.value)
}

async function handleTokenLogin() {
  const token = tokenInput.value.trim()
  if (!token) {
    errorMsg.value = '请粘贴 Cloud-Mail 登录令牌'
    return
  }
  errorMsg.value = ''
  submitting.value = true
  try {
    await postLoginToken(token)
    tokenInput.value = ''
    toast.success('令牌验证成功，正在加载控制台')
    emit('authenticated')
  } catch (err) {
    if (err instanceof ApiError) {
      errorMsg.value = err.message
    } else {
      errorMsg.value = '令牌登录失败，请检查令牌是否有效'
    }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <button
      type="button"
      class="btn btn-ghost btn-icon theme-corner"
      :aria-label="theme === 'dark' ? '切换浅色主题' : '切换深色主题'"
      @click="toggleTheme"
    >
      <Sun v-if="theme === 'dark'" :size="17" />
      <Moon v-else :size="17" />
    </button>

    <div class="login-card card">
      <div class="login-head">
        <BrandMark :size="38" />
        <div class="login-head-text">
          <h1 class="login-title">Cloud Mail MCP</h1>
          <p class="login-domain mono">mails.uov.me</p>
        </div>
      </div>

      <div class="login-intro">
        <div class="callout callout-info">
          <ShieldCheck :size="17" class="callout-icon" />
          <div>
            管理员后台复用你在 <strong class="mono">mail.uov.me</strong> 已登录的主账号会话完成身份校验，无需在此输入密码。
          </div>
        </div>
      </div>

      <button
        type="button"
        class="btn btn-primary btn-lg login-cta"
        @click="goAdminLogin"
      >
        <span>使用 mail.uov.me 主账号登录</span>
        <ArrowRight :size="16" />
      </button>

      <div class="fallback-divider">
        <button
          type="button"
          class="fallback-toggle"
          @click="showFallback = !showFallback"
        >
          <KeyRound :size="14" />
          <span>备用方式：粘贴 Cloud-Mail 登录令牌</span>
          <ChevronUp v-if="showFallback" :size="14" />
          <ChevronDown v-else :size="14" />
        </button>
      </div>

      <form
        v-if="showFallback"
        class="fallback-form"
        @submit.prevent="handleTokenLogin"
      >
        <div class="field">
          <label class="field-label" for="cloud-mail-token">Cloud-Mail 登录令牌</label>
          <textarea
            id="cloud-mail-token"
            v-model="tokenInput"
            class="textarea mono"
            rows="3"
            autocomplete="off"
            spellcheck="false"
            placeholder="粘贴主账号对应的 Cloud-Mail 登录令牌..."
          />
          <span class="field-hint">
            仅在无法通过浏览器会话跳转认证时使用，令牌仅提交至当前同域接口验证。
          </span>
        </div>

        <div v-if="errorMsg" class="callout callout-danger">
          <span>{{ errorMsg }}</span>
        </div>

        <button
          type="submit"
          class="btn btn-lg fallback-submit"
          :disabled="submitting || !tokenInput.trim()"
        >
          <Loader2 v-if="submitting" :size="16" class="spin" />
          <span>{{ submitting ? '正在验证...' : '使用令牌登录' }}</span>
        </button>
      </form>
    </div>

    <p class="login-footnote">
      独立管理控制台 · 仅向已授权主账号开放
    </p>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  position: relative;
  background:
    radial-gradient(circle at 50% -10%, var(--accent-soft), transparent 52%),
    var(--bg-canvas);
}

.theme-corner {
  position: fixed;
  top: 16px;
  right: 16px;
}

.login-card {
  width: 100%;
  max-width: 430px;
  padding: 28px 26px 24px;
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.login-head {
  display: flex;
  align-items: center;
  gap: 13px;
}

.login-title {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.login-domain {
  margin: 2px 0 0;
  font-size: 12.5px;
  color: var(--text-muted);
}

.login-cta {
  width: 100%;
  justify-content: center;
}

.fallback-divider {
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  justify-content: center;
}

.fallback-toggle {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
}

.fallback-toggle:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.fallback-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fallback-submit {
  width: 100%;
}

.login-footnote {
  margin: 18px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
