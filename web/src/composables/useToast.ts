import { ref } from 'vue'

export type ToastTone = 'success' | 'error' | 'info' | 'warning'

export interface ToastItem {
  id: number
  tone: ToastTone
  message: string
}

const toasts = ref<ToastItem[]>([])
let nextId = 1

export function useToast() {
  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function push(message: string, tone: ToastTone = 'info', duration = 3600) {
    const id = nextId++
    toasts.value.push({ id, tone, message })
    if (duration > 0) {
      window.setTimeout(() => dismiss(id), duration)
    }
    return id
  }

  return {
    toasts,
    dismiss,
    push,
    success: (message: string) => push(message, 'success', 3200),
    error: (message: string) => push(message, 'error', 5200),
    warning: (message: string) => push(message, 'warning', 4200),
    info: (message: string) => push(message, 'info', 3200)
  }
}
