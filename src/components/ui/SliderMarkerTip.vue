<script setup lang="ts">
import type { SliderMarker } from "./sliderMarker";

const props = defineProps<{
  /** 当前悬停的吸附点 */
  marker: SliderMarker;
  /** 吸附点在轨道上的百分比位置 */
  percent: number;
  /** 贴边避让的水平修正量 */
  shift: number;
}>();

const rootRef = ref<HTMLElement>();

/**
 * 获取提示根元素，供滑块测量宽度做贴边避让
 * @returns 提示根元素
 */
const getElement = (): HTMLElement | undefined => rootRef.value;

defineExpose({ getElement });
</script>

<template>
  <div
    ref="rootRef"
    class="slider-marker-tip"
    :style="{
      left: `clamp(0%, ${props.percent}%, 100%)`,
      translate: `calc(-50% + ${props.shift}px) 0`,
    }"
  >
    <span class="slider-marker-tip-label">{{ props.marker.label }}</span>
    <span v-if="props.marker.description" class="slider-marker-tip-description">
      {{ props.marker.description }}
    </span>
  </div>
</template>

<style scoped>
.slider-marker-tip {
  position: absolute;
  bottom: calc(100% + 8px);
  box-sizing: border-box;
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: max-content;
  max-width: min(360px, calc(100vw - 16px));
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid rgb(var(--s-outline-variant) / 0.3);
  background: rgb(var(--s-surface-bright));
  color: rgb(var(--s-on-surface));
  font-size: 12px;
  font-weight: 500;
  white-space: normal;
  overflow-wrap: anywhere;
  pointer-events: none;
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.18);
}

.slider-marker-tip-label {
  min-width: 0;
  white-space: normal;
}

.slider-marker-tip-description {
  min-width: 0;
  color: rgb(var(--s-on-surface-variant));
}
</style>
