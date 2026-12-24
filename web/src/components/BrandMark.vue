<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  {
    size: 32
  }
)
</script>

<template>
  <span
    class="app-logo-mark"
    :style="{
      width: `${size}px`,
      height: `${size}px`,
      borderRadius: `${Math.round(size * 0.28)}px`
    }"
    aria-hidden="true"
  >
    <svg
      :width="Math.round(size * 0.58)"
      :height="Math.round(size * 0.58)"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        fill="currentColor"
        d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2m0 4-8 5-8-5V6l8 5 8-5z"
      />
    </svg>
  </span>
</template>

<style scoped>
.app-logo-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: #ffffff;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--mh-accent, #1677ff) 76%, #ffffff) 0%,
    var(--mh-accent, #1677ff) 100%
  );
  box-shadow:
    0 2px 5px color-mix(in srgb, var(--mh-accent, #1677ff) 32%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.28);
}
</style>
