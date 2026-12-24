import { ref } from 'vue'

export type ThemeMode = 'light' | 'dark'

export interface AccentPreset {
  key: string
  label: string
  color: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { key: 'blue', label: '拂晓蓝', color: '#1677ff' },
  { key: 'indigo', label: '靛蓝', color: '#4f46e5' },
  { key: 'purple', label: '酱紫', color: '#7c3aed' },
  { key: 'pink', label: '品红', color: '#db2777' },
  { key: 'orange', label: '日暮橙', color: '#ea580c' },
  { key: 'green', label: '极光绿', color: '#16a34a' },
  { key: 'cyan', label: '明青', color: '#0891b2' },
  { key: 'slate', label: '石板灰', color: '#475569' }
]

export const DEFAULT_ACCENT = ACCENT_PRESETS[0]!.color

const STORAGE_KEY = 'cloud-mail-mcp-theme'
const ACCENT_KEY = 'mail-hub.accent'
const GLASS_KEY = 'mail-hub.glass'

const THEME_COLORS = {
  light: '#F0F4FA',
  dark: '#1A1D24'
} as const

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Ignore storage errors
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark'
  }
  return 'light'
}

function getInitialAccent(): string {
  try {
    const saved = window.localStorage.getItem(ACCENT_KEY)
    if (saved && /^#[0-9a-f]{6}$/i.test(saved)) return saved.toLowerCase()
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_ACCENT
}

function getInitialGlass(): boolean {
  try {
    return window.localStorage.getItem(GLASS_KEY) !== 'off'
  } catch {
    return true
  }
}

const theme = ref<ThemeMode>(getInitialTheme())
const accent = ref<string>(getInitialAccent())
const glass = ref<boolean>(getInitialGlass())

function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', mode)
  document.documentElement.style.colorScheme = mode
  const bg = mode === 'dark' ? THEME_COLORS.dark : THEME_COLORS.light
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = bg
}

function applyAccent(color: string): void {
  if (typeof document === 'undefined') return
  document.documentElement.style.setProperty('--mh-accent', color)
}

function applyGlass(enabled: boolean): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-glass', enabled ? 'on' : 'off')
}

applyTheme(theme.value)
applyAccent(accent.value)
applyGlass(glass.value)

export function useTheme() {
  function setTheme(mode: ThemeMode) {
    theme.value = mode
    applyTheme(mode)
    try {
      window.localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // Ignore storage errors
    }
  }

  function toggleTheme() {
    setTheme(theme.value === 'dark' ? 'light' : 'dark')
  }

  function setAccent(color: string) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return
    const next = color.toLowerCase()
    accent.value = next
    applyAccent(next)
    try {
      if (next === DEFAULT_ACCENT) window.localStorage.removeItem(ACCENT_KEY)
      else window.localStorage.setItem(ACCENT_KEY, next)
    } catch {
      // Ignore storage errors
    }
  }

  function setGlass(enabled: boolean) {
    glass.value = enabled
    applyGlass(enabled)
    try {
      if (enabled) window.localStorage.removeItem(GLASS_KEY)
      else window.localStorage.setItem(GLASS_KEY, 'off')
    } catch {
      // Ignore storage errors
    }
  }

  return {
    theme,
    accent,
    glass,
    setTheme,
    toggleTheme,
    setAccent,
    setGlass
  }
}
