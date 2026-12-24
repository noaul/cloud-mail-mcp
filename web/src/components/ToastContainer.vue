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
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: min(420px, calc(100vw - 32px));
  pointer-events: none;
}

.toast-item {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 9px 14px;
  border-radius: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow:
    0 6px 16px rgba(0, 0, 0, 0.08),
    0 3px 6px -4px rgba(0, 0, 0, 0.12);
  color: var(--text-primary);
  font-size: 13.5px;
  line-height: 1.45;
  animation: toast-drop 0.2s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

@keyframes toast-drop {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.97);
  }
}

.toast-icon {
  flex-shrink: 0;
}

.toast-success .toast-icon {
  color: var(--success);
}

.toast-error .toast-icon {
  color: var(--danger);
}

.toast-warning .toast-icon {
  color: var(--warning);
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
