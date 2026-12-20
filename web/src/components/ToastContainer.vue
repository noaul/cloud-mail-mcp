<script setup lang="ts">
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X
} from 'lucide-vue-next'
import { useToast } from '../composables/useToast'

const { toasts, dismiss } = useToast()
</script>

<template>
  <Teleport to="body">
    <div class="toast-stack" aria-live="polite">
      <div
        v-for="item in toasts"
        :key="item.id"
        class="toast-item"
        :class="`toast-${item.tone}`"
      >
        <CheckCircle2 v-if="item.tone === 'success'" :size="16" class="toast-icon" />
        <AlertCircle v-else-if="item.tone === 'error'" :size="16" class="toast-icon" />
        <AlertTriangle v-else-if="item.tone === 'warning'" :size="16" class="toast-icon" />
        <Info v-else :size="16" class="toast-icon" />
        <span class="toast-msg">{{ item.message }}</span>
        <button
          type="button"
          class="toast-close"
          aria-label="关闭通知"
          @click="dismiss(item.id)"
        >
          <X :size="14" />
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 80;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(380px, calc(100vw - 32px));
}

.toast-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 11px 13px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.45;
}

.toast-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.toast-success {
  border-color: var(--success-border);
}
.toast-success .toast-icon {
  color: var(--success);
}

.toast-error {
  border-color: var(--danger-border);
}
.toast-error .toast-icon {
  color: var(--danger);
}

.toast-warning {
  border-color: var(--warning-border);
}
.toast-warning .toast-icon {
  color: var(--warning);
}

.toast-info {
  border-color: var(--info-border);
}
.toast-info .toast-icon {
  color: var(--info);
}

.toast-msg {
  flex: 1;
  word-break: break-word;
}

.toast-close {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  display: inline-flex;
  border-radius: 4px;
}

.toast-close:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
</style>
