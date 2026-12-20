import type { Account } from '../types'

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function formatDateTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function formatShortTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '—'
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  const sameDay =
    sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }
  if (sameYear) {
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function formatRelativeTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—'
  const diff = Date.now() - ms
  if (diff < 0) return formatShortTime(ms)
  const sec = Math.floor(diff / 1000)
  if (sec < 10) return '刚刚'
  if (sec < 60) return `${sec} 秒前`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  const days = Math.floor(hr / 24)
  if (days < 7) return `${days} 天前`
  return formatShortTime(ms)
}

export function formatNumber(n?: number | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '0'
  return n.toLocaleString('zh-CN')
}

export function findAccountEmail(
  accounts: Account[],
  accountId: number
): string {
  const found = accounts.find((a) => a.id === accountId)
  return found ? found.email : `邮箱 #${accountId}`
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    textarea.style.top = '0'
    textarea.setAttribute('readonly', '')
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export function buildAdminLoginUrl(): string {
  const params = new URLSearchParams(window.location.search)
  const ret = params.get('return')
  if (ret) {
    return `/admin/login?return=${encodeURIComponent(ret)}`
  }
  if (['#/api','#api'].includes(window.location.hash)) return '/admin/login?return=%2F%23%2Fapi'
  return '/admin/login'
}
