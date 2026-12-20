<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  {
    size: 30
  }
)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect width="36" height="36" rx="9" fill="var(--accent)" />
    <rect
      x="7.5"
      y="11"
      width="21"
      height="14.5"
      rx="2.6"
      stroke="white"
      stroke-width="1.9"
    />
    <path
      d="M8.8 12.6L18 19.2L27.2 12.6"
      stroke="white"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle cx="27.5" cy="9.5" r="3.2" fill="#38BDF8" stroke="var(--accent)" stroke-width="1.4" />
  </svg>
</template>
