<script setup lang="ts">
import type { LyricDisplayLine } from "@shared/types/lyrics";

import { DEFAULTS, type LyricAlignment, type SpringParams, LyricRenderer } from "lyric-dom";
import "lyric-dom/renderer.css";
import { annotateAgentLabels, resolveAgentLabelAlign } from "@/utils/lyric/agentLabels";

const props = withDefaults(
  defineProps<{
    /** 歌词行数据数组 */
    lyricLines: LyricDisplayLine[];
    /** 是否正在播放 */
    playing?: boolean;
    /**
     * 激活行在容器中的对齐位置
     * @range 0 ~ 1（0 = 顶部，1 = 底部）
     * @default 0.35
     */
    alignPosition?: number;
    /** 歌词水平对齐方式，auto 按声部自动布局 */
    alignment?: LyricAlignment;
    /**
     * 逐字掩码渐变宽度比例（相对于文字高度）
     * @range 0 ~ 1（0 = 硬切，1 = 全字高渐变）
     * @default 0.5
     */
    wordFadeWidth?: number;
    /** 弹簧物理参数（mass / damping / stiffness / soft） */
    springConfig?: Partial<SpringParams>;
    /**
     * 用户滚动后自动回弹到激活行的延迟时间
     * @unit 毫秒
     * @default 5000
     */
    scrollResetDelay?: number;
    /**
     * 触发间奏圆点动画的最小间隔时长
     * @unit 毫秒
     * @default 4000
     */
    minInterludeGap?: number;
    /**
     * 间奏圆点呼吸动画的目标周期
     * @unit 毫秒
     * @default 1500
     */
    breatheCycleTarget?: number;
    /**
     * 非激活行的基础透明度
     * @range 0 ~ 1（0 = 完全透明，1 = 不透明）
     * @default 0.2
     */
    inactiveAlpha?: number;
    /**
     * 是否隐藏已播放行
     * @default false
     */
    hidePassedLines?: boolean;
    /**
     * 是否启用逐行模糊效果
     * @default false
     */
    enableBlur?: boolean;
    /**
     * 是否启用逐字高亮效果
     * @default true
     */
    enableWordHighlight?: boolean;
    /**
     * 是否启用逐字上浮动画
     * @default false
     */
    enableFloatAnimation?: boolean;
    /**
     * 是否启用强调效果（缩放 + 辉光 + 正弦浮动）
     * @default false
     */
    enableEmphasizeEffect?: boolean;
    /**
     * 触发长音节强调的最小持续时间（毫秒）
     * @default 1000
     */
    emphasizeMinDuration?: number;
    /**
     * 是否启用歌词行缩放效果
     * @default true
     */
    enableScale?: boolean;
    /** 是否显示翻译歌词 @default true */
    showTranslation?: boolean;
    /** 是否显示逐行音译 @default true */
    showRomanization?: boolean;
    /** 是否显示逐词音译 @default true */
    showWordRomanization?: boolean;
    /** 是否显示歌词行上的演唱者与唱段标签 @default true */
    showAgentLabels?: boolean;
    /** 是否显示词内注音 @default false */
    showRuby?: boolean;
    /** 是否始终将背景行置于主行下方 @default false */
    bgAlwaysBelow?: boolean;
    /** 是否对超长行做平衡换行 @default true */
    enableBalancedWrap?: boolean;
    /** 是否启用滚动预滚优化 @default true */
    enableScrollPreroll?: boolean;
    /** 挂载时的初始播放时间（毫秒）@default 0 */
    initialTime?: number;
  }>(),
  {
    playing: false,
    alignPosition: DEFAULTS.alignPosition,
    alignment: DEFAULTS.alignment,
    wordFadeWidth: DEFAULTS.wordFadeWidth,
    scrollResetDelay: DEFAULTS.scrollResetDelay,
    minInterludeGap: DEFAULTS.minInterludeGap,
    breatheCycleTarget: DEFAULTS.breatheCycleTarget,
    inactiveAlpha: DEFAULTS.inactiveAlpha,
    hidePassedLines: DEFAULTS.hidePassedLines,
    enableBlur: DEFAULTS.enableBlur,
    enableWordHighlight: DEFAULTS.enableWordHighlight,
    enableFloatAnimation: DEFAULTS.enableFloatAnimation,
    enableEmphasizeEffect: DEFAULTS.enableEmphasizeEffect,
    emphasizeMinDuration: DEFAULTS.emphasizeMinDuration,
    enableScale: DEFAULTS.enableScale,
    showTranslation: true,
    showRomanization: true,
    showWordRomanization: true,
    showAgentLabels: true,
    showRuby: DEFAULTS.showRuby,
    bgAlwaysBelow: DEFAULTS.bgAlwaysBelow,
    enableBalancedWrap: DEFAULTS.enableBalancedWrap,
    enableScrollPreroll: DEFAULTS.enableScrollPreroll,
    initialTime: 0,
  },
);

interface Emits {
  /** 用户点击歌词行时触发，参数为该行起始时间（毫秒），用于跳转播放进度 */
  (e: "seek", timeMs: number): void;
  /** 首次布局与逐字测量完成 */
  (e: "ready"): void;
}

const emit = defineEmits<Emits>();

/** 带阶段/演唱者标签的展示歌词 */
const labeledLyrics = computed(() => annotateAgentLabels(props.lyricLines, props.showAgentLabels));

/** 标签注入需要访问的渲染器内部字段 */
interface LyricRendererInternals {
  /** 渲染器实际参与布局的行，含滚动预滚后的副本 */
  lines: LyricDisplayLine[];
  /** 与 lines 下标一一对应的行元素，背景行为 .lp-line-bg */
  lineElements: HTMLElement[];
  /** 重新测量所有行高度 */
  measureLineHeights: () => void;
  /** 按缓存行高重新计算布局 */
  calculateLayout: (syncImmediate: boolean, noCascade?: boolean) => void;
}

/** 阶段标签的类名 */
const AGENT_LABEL_CLASS = "lp-agent-label";

/**
 * 计算标签应使用的水平对齐
 *
 * 显式对齐设置直接跟随配置；auto 模式才读取行元素受样式影响后的对齐
 * @param lineElement - 标签所属歌词行元素
 * @param line - 歌词行
 * @returns 标签的水平对齐
 */
const resolveLineLabelAlign = (
  lineElement: HTMLElement,
  line: LyricDisplayLine,
): Exclude<LyricAlignment, "auto"> => {
  if (props.alignment !== "auto") return props.alignment;
  return resolveAgentLabelAlign(lineElement, line.isDuet);
};

const containerRef = ref<HTMLElement>();
const bottomLineEl = ref<HTMLElement>();
let renderer: LyricRenderer | null = null;
/** 监听渲染器重建行 DOM 的观察器 */
let lineObserver: MutationObserver | null = null;
/** 冻结状态标志 */
let isFrozen = false;
/** 冻结期间收到的待应用歌词（父容器 display:none 时无法测量，需延迟） */
let pendingLyrics: LyricDisplayLine[] | null = null;

/**
 * 把阶段/演唱者标签注入行元素并同步行高
 *
 * 标签作为 .lp-line 的流式子元素，高度变化后需要主动重测，
 * 否则布局仍使用注入前缓存的行高
 */
const syncLineLabels = (): void => {
  if (!renderer) return;
  const internals = renderer as unknown as LyricRendererInternals;
  const { lines, lineElements } = internals;
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const lineElement = lineElements[index];
    if (!line || !lineElement || line.isBG) continue;
    const text = line.agentLabel?.trim() ?? "";
    const firstChild = lineElement.firstElementChild;
    let labelElement =
      firstChild instanceof HTMLElement && firstChild.classList.contains(AGENT_LABEL_CLASS)
        ? firstChild
        : null;
    if (!text) {
      if (labelElement) {
        labelElement.remove();
        changed = true;
      }
      continue;
    }
    if (!labelElement) {
      labelElement = document.createElement("div");
      labelElement.className = `lp-sub ${AGENT_LABEL_CLASS}`;
      lineElement.prepend(labelElement);
      changed = true;
    }
    if (labelElement.textContent !== text) {
      labelElement.textContent = text;
      changed = true;
    }
    const duet = String(Boolean(line.isDuet));
    if (labelElement.dataset.duet !== duet) {
      labelElement.dataset.duet = duet;
      changed = true;
    }
    const textAlign = resolveLineLabelAlign(lineElement, line);
    if (labelElement.style.textAlign !== textAlign) {
      labelElement.style.textAlign = textAlign;
      changed = true;
    }
  }
  if (!changed) return;
  internals.measureLineHeights();
  internals.calculateLayout(false);
};

/**
 * 推送当前播放时间，驱动歌词滚动与逐字高亮
 * @param time - 当前播放时间（毫秒）
 * @param _isSeeking - 是否处于跳转状态
 */
const setCurrentTime = (time: number, _isSeeking = false) => {
  renderer?.setCurrentTime(time);
};

const freeze = () => {
  isFrozen = true;
  renderer?.freeze();
};

const resume = () => {
  isFrozen = false;
  // 应用冻结期间缓冲的歌词变更
  if (pendingLyrics) {
    renderer?.setLyrics(pendingLyrics);
    syncLineLabels();
    pendingLyrics = null;
  }
  renderer?.resume();
};

defineExpose({ setCurrentTime, freeze, resume });

const handleLineClick = (timeMs: number) => {
  emit("seek", timeMs);
};

onMounted(async () => {
  if (!containerRef.value) return;
  const {
    lyricLines: _lyricLines,
    initialTime: _initialTime,
    showAgentLabels: _showAgentLabels,
    ...config
  } = props;
  renderer = new LyricRenderer(containerRef.value, {
    ...config,
    springConfig: props.springConfig ?? {},
    onLineClick: handleLineClick,
  });
  if (props.initialTime > 0) {
    renderer.setCurrentTime(props.initialTime);
  }
  if (props.lyricLines.length > 0) {
    renderer.setLyrics(labeledLyrics.value);
    syncLineLabels();
  }
  lineObserver = new MutationObserver(() => syncLineLabels());
  lineObserver.observe(containerRef.value, { childList: true, subtree: true });
  bottomLineEl.value = renderer.getBottomLineElement();
  const current = renderer;
  await nextTick();
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  if (renderer === current) emit("ready");
});

onUnmounted(() => {
  lineObserver?.disconnect();
  lineObserver = null;
  renderer?.dispose();
  renderer = null;
});

/** 更新歌词数据 */
const updateLyrics = (): void => {
  if (isFrozen) {
    pendingLyrics = labeledLyrics.value;
  } else {
    renderer?.setLyrics(labeledLyrics.value);
    syncLineLabels();
  }
};

watch(labeledLyrics, updateLyrics);

watch(
  () => props.playing,
  (v) => renderer?.setPlaying(v),
);

watch(
  () => props.alignPosition,
  (v) => renderer?.setConfig({ alignPosition: v }),
);

watch(
  () => props.wordFadeWidth,
  (v) => renderer?.setConfig({ wordFadeWidth: v }),
);

watch(
  () => props.alignment,
  (v) => {
    renderer?.setConfig({ alignment: v });
    syncLineLabels();
  },
);

watch(
  () => props.springConfig,
  (v) => {
    if (v) renderer?.setConfig({ springConfig: v });
  },
  { deep: true },
);

watch(
  () => props.scrollResetDelay,
  (v) => renderer?.setConfig({ scrollResetDelay: v }),
);

watch(
  () => props.minInterludeGap,
  (v) => renderer?.setConfig({ minInterludeGap: v }),
);

watch(
  () => props.breatheCycleTarget,
  (v) => renderer?.setConfig({ breatheCycleTarget: v }),
);

watch(
  () => props.inactiveAlpha,
  (v) => renderer?.setConfig({ inactiveAlpha: v }),
);

watch(
  () => props.hidePassedLines,
  (v) => renderer?.setConfig({ hidePassedLines: v }),
);

watch(
  () => props.enableBlur,
  (v) => renderer?.setConfig({ enableBlur: v }),
);

watch(
  () => props.enableWordHighlight,
  (v) => renderer?.setConfig({ enableWordHighlight: v }),
);

watch(
  () => props.enableScale,
  (v) => renderer?.setConfig({ enableScale: v }),
);

watch(
  () => props.enableFloatAnimation,
  (v) => renderer?.setConfig({ enableFloatAnimation: v }),
);

watch(
  () => props.enableEmphasizeEffect,
  (v) => renderer?.setConfig({ enableEmphasizeEffect: v }),
);

watch(
  () => props.emphasizeMinDuration,
  (v) => renderer?.setConfig({ emphasizeMinDuration: v }),
);

watch(
  () => props.showTranslation,
  (v) => renderer?.setConfig({ showTranslation: v }),
);

watch(
  () => props.showRomanization,
  (v) => renderer?.setConfig({ showRomanization: v }),
);

watch(
  () => props.showWordRomanization,
  (v) => renderer?.setConfig({ showWordRomanization: v }),
);

watch(
  () => props.showRuby,
  (v) => renderer?.setConfig({ showRuby: v }),
);

watch(
  () => props.bgAlwaysBelow,
  (v) => renderer?.setConfig({ bgAlwaysBelow: v }),
);

watch(
  () => props.enableBalancedWrap,
  (v) => renderer?.setConfig({ enableBalancedWrap: v }),
);

watch(
  () => props.enableScrollPreroll,
  (v) => renderer?.setConfig({ enableScrollPreroll: v }),
);
</script>

<template>
  <div ref="containerRef">
    <Teleport v-if="bottomLineEl" :to="bottomLineEl">
      <slot name="bottom">
        <LyricCredit />
      </slot>
    </Teleport>
  </div>
</template>

<style scoped>
:deep(.lp-agent-label) {
  box-sizing: border-box;
  width: 100%;
  font-size: 0.65em;
  overflow-wrap: anywhere;
  white-space: normal;
  pointer-events: none;
}
</style>
