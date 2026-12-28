<script setup lang="ts">
import type { BadgeTone } from "@nexora/design-system";

withDefaults(
  defineProps<{
    tone?: BadgeTone;
  }>(),
  {
    tone: "neutral",
  }
);
</script>

<template>
  <span class="nx-badge" :class="'tone-' + tone">
    <slot />
  </span>
</template>

<style scoped>
.nx-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--nx-radius-full, 9999px);
  font-size: var(--nx-font-size-xs, 11px);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}
.tone-neutral { background: var(--nx-color-surface-active); color: var(--nx-color-text-secondary); }
.tone-primary { background: var(--nx-color-primary-muted); color: var(--nx-color-primary); }
.tone-success { background: var(--nx-color-success-muted); color: var(--nx-color-success); }
.tone-warning { background: var(--nx-color-warning-muted); color: var(--nx-color-warning); }
.tone-danger { background: var(--nx-color-danger-muted); color: var(--nx-color-danger); }
.tone-info { background: var(--nx-color-info-muted); color: var(--nx-color-info); }
</style>
