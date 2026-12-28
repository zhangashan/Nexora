<script setup lang="ts">
import { computed } from "vue";
import { NEXORA_ICONS, type NexoraIconName } from "@nexora/design-system";

const props = withDefaults(
  defineProps<{
    name: NexoraIconName;
    size?: number;
    strokeWidth?: number;
  }>(),
  {
    size: 16,
    strokeWidth: 1.75,
  }
);

const innerSvg = computed(() => NEXORA_ICONS[props.name]);
</script>

<template>
  <svg
    class="nx-icon"
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    v-html="innerSvg"
  />
</template>

<style scoped>
.nx-icon {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}
</style>
