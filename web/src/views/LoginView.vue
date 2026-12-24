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

    <div class="login-card">
      <div class="login-head">
        <BrandMark :size="40" />
        <div class="login-head-text">
          <h1 class="login-title">Mail Hub MCP</h1>
          <p class="login-domain mono">mails.uov.me</p>
        </div>
      </div>

      <div class="callout callout-info">
        <ShieldCheck :size="17" class="callout-icon" />
        <div>
          复用已登录的 <strong class="mono">mail.uov.me</strong> 主账号会话完成验证，无需输入密码。
        </div>
      </div>

      <button
        type="button"
        class="btn btn-primary btn-lg login-cta"
        @click="goAdminLogin"
      >
        <span>使用主账号登录</span>
        <ArrowRight :size="16" class="cta-arrow" />
      </button>

      <div class="fallback-divider">
        <button
          type="button"
          class="fallback-toggle"
          @click="showFallback = !showFallback"
        >
          <KeyRound :size="14" />
          <span>备用：粘贴登录令牌</span>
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
      统一邮箱 MCP 与 API 网关 · 仅限授权主账号
    </p>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  position: relative;
  background:
    radial-gradient(45vmax 40vmax at -6% 2%, color-mix(in srgb, var(--mh-accent) 32%, transparent), transparent 70%),
    radial-gradient(40vmax 36vmax at 6% 100%, color-mix(in srgb, #a78bfa 28%, transparent), transparent 70%),
    radial-gradient(36vmax 32vmax at 100% -4%, color-mix(in srgb, #5eead4 22%, transparent), transparent 70%),
    var(--bg-canvas);
}

.theme-corner {
  position: fixed;
  top: 16px;
  right: 16px;
}

.login-card {
  width: 100%;
  max-width: 420px;
  padding: 30px 28px 26px;
  border-radius: 20px;
  background: var(--bg-surface);
  border: 1px solid var(--mh-glass-border);
  box-shadow:
    var(--mh-glass-shadow),
    0 0 0 1px var(--mh-glass-edge);
  display: flex;
  flex-direction: column;
  gap: 18px;
  animation: login-rise 0.45s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

@keyframes login-rise {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
}

.login-head {
  display: flex;
  align-items: center;
  gap: 13px;
}

.login-title {
  margin: 0;
  font-size: 20px;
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
  height: 44px;
  justify-content: center;
  font-weight: 600;
  box-shadow: 0 8px 20px -8px color-mix(in srgb, var(--accent) 60%, transparent);
  transition:
    transform 0.15s ease,
    box-shadow 0.2s ease,
    background-color 0.2s ease;
}

.login-cta:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 12px 24px -8px color-mix(in srgb, var(--accent) 66%, transparent);
}

.cta-arrow {
  transition: transform 0.18s ease;
}

.login-cta:hover .cta-arrow {
  transform: translateX(3px);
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
  padding: 5px 9px;
  border-radius: 7px;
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
