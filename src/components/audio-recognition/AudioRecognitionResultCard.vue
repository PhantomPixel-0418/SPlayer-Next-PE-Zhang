<script setup lang="ts">
import type { LyricLine } from "lyric-kit";
import type { AudioRecognitionResult } from "@/stores/audioRecognition";
import { isPlatform } from "@shared/types/platform";
import Lyrics from "@/components/player/Lyrics/index.vue";
import { parseLyricForDisplay } from "@/services/lyric/displayParse";
import { buildLyricEnhancementRequest } from "@/services/lyric/enhancement";
import {
  isBetterFormat,
  isPluginLyricPreferred,
  resolveLocalExternalLyrics,
  resolveOnlineByPreference,
  resolvePluginLyric,
  resolveStreamingByPreference,
  resolveTTMLOverlay,
  resolveUserLyric,
  type ResolvedLyric,
} from "@/services/lyric/resolve";
import { applyLyricCjkTransform } from "@/utils/lyric/cjkTransform";
import { getLyricOffset } from "@/services/lyric/offsetCache";
import { openExternal } from "@/utils/url";
import { formatTime } from "@/utils/time";
import { formatTimePairFor } from "@/composables/useTimeFormat";
import { useFavorite } from "@/composables/useFavorite";
import { useDownload } from "@/composables/useDownload";
import { navigateToAlbum, navigateToArtist, navigateToVideo } from "@/utils/navigate";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import { getCurrentTime as getPlayerCurrentTime } from "@/services/playback";

const props = defineProps<{
  result: AudioRecognitionResult;
  controlled: boolean;
  playing: boolean;
}>();

const emit = defineEmits<{
  play: [];
  addToPlaylist: [track: AudioRecognitionResult["track"]];
}>();

const { t } = useI18n();
const router = useRouter();
const settings = useSettingsStore();
const status = useStatusStore();
const fav = useFavorite();
const { enqueue: enqueueDownload } = useDownload();
const lyricRef = ref<InstanceType<typeof Lyrics>>();
const lyricInitialTime = ref(0);
const lyricLines = shallowRef<LyricLine[]>([]);
const lyricLoading = ref(false);
const currentTimeText = ref("");
const cardRef = shallowRef<HTMLElement | null>(null);
const cardInViewport = ref(false);
const pageHidden = ref(false);
let loadToken = 0;
let pendingLyric: ResolvedLyric | null = null;
let timelineRafId = 0;
let disposed = false;
let lastDisplayedSecond = -1;

/** 判断候选歌词经显示解析与排除规则后是否仍有可展示的有效行 */
const isDisplayableLyric = (lyric: ResolvedLyric): boolean => {
  try {
    return (
      parseLyricForDisplay({
        source: lyric.source,
        input: lyric.input,
        track: props.result.track,
      }).lines.length > 0
    );
  } catch {
    return false;
  }
};

/** 仅保留可展示的候选歌词，无效候选不覆盖已有内容 */
const pickDisplayableLyric = (lyric: ResolvedLyric | null): ResolvedLyric | null =>
  lyric && isDisplayableLyric(lyric) ? lyric : null;

/** 解析识曲候选的最终歌词，与全屏播放共用来源偏好、插件与 TTML 升级流程 */
const resolveRecognitionLyric = async (
  track: AudioRecognitionResult["track"],
  isCurrent: () => boolean,
): Promise<ResolvedLyric | null> => {
  /** 只按可展示性过滤候选，不改动当前展示的歌词来源 */
  const acceptCandidate = (lyric: ResolvedLyric | null): ResolvedLyric | null =>
    pickDisplayableLyric(lyric);
  /** 在线与插件两路各自解析时，记录实际用于展示且格式最优先的候选 */
  let fallback: ResolvedLyric | null = null;
  /** 展示优先级比较与实际展示是否已提交分开，避免新来源的偏移与贡献者领先于歌词行更新 */
  let submitted: ResolvedLyric | null = null;
  /**
   * 按格式优先级渐进展示候选，与全屏播放的抢占逻辑一致
   * @param lyric - 待展示候选
   * @param online - 候选是否来自在线平台路径
   * @returns 是否被接受
   */
  const showCandidate = (lyric: ResolvedLyric, online = false): boolean => {
    const accepted = acceptCandidate(lyric);
    if (!accepted) return false;
    if (!isCurrent()) return true;
    if (submitted) {
      if (submitted === accepted) return true;
      const better =
        isBetterFormat(accepted.source.format, submitted.source.format) ||
        // 插件优选：在线候选只在格式更优时替换插件，插件候选同格式时替换正在复核的在线候选
        (!online &&
          submitted.source.source === "online" &&
          submitted.source.format === accepted.source.format);
      if (!better) return false;
    }
    submitted = accepted;
    fallback = accepted;
    pendingLyric = accepted;
    void processLyric(accepted);
    return true;
  };
  const userLyric = pickDisplayableLyric(await resolveUserLyric(track));
  if (!isCurrent()) return null;
  if (userLyric) {
    showCandidate(userLyric);
    return userLyric;
  }
  if (track.source === "plugin") {
    const plugin = pickDisplayableLyric(await resolvePluginLyric(track));
    if (!isCurrent()) return null;
    if (plugin) showCandidate(plugin);
    return plugin;
  }
  const pluginTask = isPluginLyricPreferred() ? resolvePluginLyric(track) : null;
  let base: ResolvedLyric | null = null;
  if (track.source === "streaming") {
    base = pickDisplayableLyric(
      await resolveStreamingByPreference(track, {
        shouldContinue: isCurrent,
        onCandidate: (lyric) => void showCandidate(lyric),
      }),
    );
  } else if (isPlatform(track.source)) {
    const online = await resolveOnlineByPreference(track, {
      shouldContinue: isCurrent,
      onCandidate: (lyric) => void showCandidate(lyric, true),
      // 排除规则或解析后为空的首选平台不再挡住其余平台的歌词
      isUsable: isDisplayableLyric,
    });
    base = pickDisplayableLyric(online ? { source: online.source, input: online.input } : null);
  } else if (track.source === "local") {
    base = pickDisplayableLyric(await resolveLocalExternalLyrics(track));
  }
  if (!isCurrent()) return null;
  if (base) showCandidate(base, true);
  if (pluginTask) {
    // 在线与插件两路各自就绪即展示，较慢的插件只在格式更优时替换在线候选
    const plugin = pickDisplayableLyric(await pluginTask);
    if (!isCurrent()) return null;
    if (plugin) showCandidate(plugin);
  } else if (!base) {
    const plugin = pickDisplayableLyric(await resolvePluginLyric(track));
    if (!isCurrent()) return null;
    if (plugin) showCandidate(plugin);
  }
  const resolvedBase = fallback as ResolvedLyric | null;
  const shouldTryTTML =
    !resolvedBase ||
    (resolvedBase.source.source === "online" &&
      resolvedBase.source.format !== "ttml" &&
      !resolvedBase.pinned);
  if (!shouldTryTTML) return resolvedBase;
  // TTML 升级前校验展示有效性，直取结果都无效时回退搜索，已有基础歌词时保持不变
  const ttml = pickDisplayableLyric(
    await resolveTTMLOverlay(
      track,
      resolvedBase
        ? { format: resolvedBase.source.format, content: resolvedBase.input.content }
        : null,
      isDisplayableLyric,
    ),
  );
  if (!isCurrent()) return null;
  if (ttml && (!resolvedBase || isBetterFormat(ttml.source.format, resolvedBase.source.format))) {
    showCandidate(ttml);
    return ttml;
  }
  if (!resolvedBase) lyricLoading.value = false;
  return resolvedBase;
};

const lyricAuthors = ref<string[]>([]);
const activeLyric = shallowRef<ResolvedLyric | null>(null);
let renderToken = 0;
let pendingEnhancementId: string | null = null;

/** 取消当前卡片尚未完成的 AI 歌词增强请求 */
const cancelPendingEnhancement = (): void => {
  if (!pendingEnhancementId) return;
  window.api.lyricEnhancement.cancel?.(pendingEnhancementId);
  pendingEnhancementId = null;
};

/**
 * 当前候选的歌词偏移：统一按偏移事件携带的曲目与歌词源读取缓存，
 * 缺失时回退持久化配置，避免来源交接错位或 activeLyric 为空时丢失实时偏移
 */
const candidateLyricOffset = computed(() => {
  const source = activeLyric.value?.source;
  if (!source) return 0;
  return getLyricOffset(props.result.track.id, source, settings.system.player.lyricOffsets);
});

/** 为当前候选加载并解析歌词，与全屏播放共用解析与增强管线 */
const loadLyric = async (): Promise<void> => {
  const token = ++loadToken;
  renderToken += 1;
  const baseRenderToken = renderToken;
  cancelPendingEnhancement();
  pendingLyric = null;
  activeLyric.value = null;
  lyricLines.value = [];
  lyricAuthors.value = [];
  lyricLoading.value = true;
  try {
    await resolveRecognitionLyric(props.result.track, () => token === loadToken);
  } catch {
    // 歌词预览失败不影响识曲候选本身
  } finally {
    // 已有首个候选或候选仍在处理中时保持加载态，等首版歌词处理完成后再结束
    if (token === loadToken && !activeLyric.value && renderToken === baseRenderToken) {
      lyricLoading.value = false;
    }
  }
};

/** 把已解析的歌词按简繁与 AI 增强设置生成展示版本 */
const processLyric = async (resolved: ResolvedLyric): Promise<void> => {
  const token = ++renderToken;
  cancelPendingEnhancement();
  let baseReady = false;
  try {
    const { source, input } = resolved;
    const parsed = parseLyricForDisplay({ source, input, track: props.result.track });
    const baseLines = parsed.lines;
    const authors = parsed.authors;
    const { locale, lyric: lyricSettings } = settings;
    const cjkMode = lyricSettings.cjkTransform;
    const needsCjkTransform = cjkMode !== "none";
    const enhancementRequest = lyricSettings.previewEnhancement
      ? buildLyricEnhancementRequest(
          baseLines,
          source,
          props.result.track,
          locale,
          lyricSettings.llmTranslation,
          lyricSettings.pronunciationOptimization,
          lyricSettings.pronunciationGranularity,
          lyricSettings.llmRuby,
        )
      : null;
    let enhancement: Promise<{ lines: LyricLine[]; warnings: string[] } | null> | null = null;
    if (enhancementRequest) {
      // 候选预览需单独授权后才提交歌词增强；走独立预览接口使用配额，重载或离开页面时取消
      const requestId = crypto.randomUUID();
      pendingEnhancementId = requestId;
      enhancement = window.api.lyricEnhancement
        .preview(enhancementRequest, requestId)
        .catch(() => null)
        .finally(() => {
          if (pendingEnhancementId === requestId) pendingEnhancementId = null;
        });
    }
    let transformed = baseLines;
    if (needsCjkTransform) {
      try {
        transformed = await applyLyricCjkTransform(baseLines, cjkMode);
      } catch {
        transformed = baseLines;
      }
    }
    if (token !== renderToken) return;
    // 来源、贡献者与基础歌词行在同一轮 token 校验后统一提交，避免偏移与作者先切到新来源
    activeLyric.value = resolved;
    if (pendingLyric === resolved) pendingLyric = null;
    lyricAuthors.value = authors;
    lyricInitialTime.value = getLyricTime();
    lyricLines.value = transformed;
    lyricLoading.value = false;
    baseReady = true;
    if (!enhancement) return;
    const result = await enhancement;
    if (!result || token !== renderToken) return;
    const enhanced = needsCjkTransform
      ? await applyLyricCjkTransform(result.lines, cjkMode)
      : result.lines;
    if (token !== renderToken) return;
    lyricLines.value = enhanced;
  } catch {
    // 歌词解析或增强失败时保留现有内容，避免加载态无法结束
  } finally {
    if (!baseReady && token === renderToken) lyricLoading.value = false;
  }
};

const handleEnhancementChanged = (): void => {
  const target = pendingLyric ?? activeLyric.value;
  if (target) void processLyric(target);
};

watch(
  [
    () => props.result.track.id,
    () => settings.lyric.lyricSourcePreference,
    () => settings.lyric.lyricSourceOrder.join(","),
    () => settings.lyric.lyricFormatOrder.join(","),
    () => settings.lyric.smartPreferOnline,
    () => settings.lyric.preferPluginLyric,
    () => settings.system.lyric.enableOnlineTTMLLyric,
    () => settings.system.localLyric.enableLocalLyricOverride,
    () => settings.system.localLyric.repoDirs.join(","),
  ],
  () => void loadLyric(),
  { immediate: true },
);

watch(
  [
    () => settings.locale,
    () => settings.lyric.detectBackgroundLyrics,
    () => settings.lyric.cjkTransform,
    () => settings.lyric.autoGenerateWordByWord,
    () => settings.lyric.llmTranslation,
    () => settings.lyric.pronunciationOptimization,
    () => settings.lyric.pronunciationGranularity,
    () => settings.lyric.llmRuby,
    () => settings.lyric.previewEnhancement,
  ],
  () => {
    const target = pendingLyric ?? activeLyric.value;
    if (target) void processLyric(target);
  },
);

watch(
  [
    () => settings.lyric.enableExcludeLyrics,
    () => settings.lyric.excludeLyricsUserKeywords,
    () => settings.lyric.excludeLyricsUserRegexes,
  ],
  () => void loadLyric(),
);

const lyricActive = computed(
  () => cardInViewport.value && !status.isPlayerExpanded && !pageHidden.value,
);
const lyricPlaying = computed(
  () =>
    lyricActive.value &&
    (props.controlled ? status.isPlaying : props.result.positionAtResult !== null),
);
/** 识曲结果卡宽度有限，自适应字号按全屏比例的 75% 缩放 */
const ADAPTIVE_LYRIC_FONT_SCALE = 0.75;
const lyricFontSize = computed(() =>
  settings.lyric.adaptiveFontSize
    ? `calc(${settings.lyric.fontSize} / 1080 * 100vh * ${ADAPTIVE_LYRIC_FONT_SCALE})`
    : `${settings.lyric.fontSize}px`,
);
const lyricSubFontSize = computed(() => {
  if (settings.lyric.translationFontSizeFollowMain) return "max(0.5em, 12px)";
  return settings.lyric.adaptiveFontSize
    ? `max(12px, calc(${settings.lyric.translationFontSize} / 1080 * 100vh * ${ADAPTIVE_LYRIC_FONT_SCALE}))`
    : `${settings.lyric.translationFontSize}px`;
});
const track = computed(() => props.result.track);
const canAddToPlaylist = computed(
  () => track.value.source === "local" || track.value.source === "netease",
);
const canDownload = computed(
  () =>
    track.value.source !== "local" &&
    track.value.source !== "plugin" &&
    settings.system.download.enabled,
);
const canWatchMv = computed(() => !!track.value.mv && track.value.mv !== "0");
const favoriteTitle = computed(() =>
  t(fav.isLiked(track.value) ? "audioRecognition.unfavorite" : "audioRecognition.favorite"),
);
const addToPlaylistTitle = computed(() =>
  t("collection.addTo", { type: t("collection.playlist") }),
);

/** 按歌名跳转同名搜索 */
const searchSame = (): void => {
  const current = track.value;
  void router.push({
    path: "/search",
    query: {
      q: current.title,
      ...(current.source === "plugin"
        ? { plugin: current.plugin?.pluginId, source: current.plugin?.source }
        : {}),
    },
  });
};

/** 候选曲目总时长（毫秒），详情未返回时长时用正在播放的同一首歌补全，保证时长文案仍可显示 */
const trackTotalMs = computed(() => {
  const duration = props.result.track.duration ?? 0;
  if (duration > 0) return duration;
  return props.controlled ? status.duration : 0;
});

/** 获取候选歌词当前的非响应式时间，超出歌曲总时长时按总时长封顶 */
const getTimelineCurrentTime = (): number | null => {
  const total = trackTotalMs.value;
  if (props.controlled) {
    const position = getPlayerCurrentTime();
    return total > 0 ? Math.min(position, total) : position;
  }
  if (props.result.positionAtResult === null) return null;
  const position = Math.max(
    0,
    props.result.positionAtResult + Math.max(0, performance.now() - props.result.resultTimestamp),
  );
  return total > 0 ? Math.min(position, total) : position;
};

/** 读取叠加候选歌词偏移后的时间；没有播放位置时偏移不生效，从 0 开始 */
const getLyricTime = (): number => {
  const currentTime = getTimelineCurrentTime();
  return currentTime === null ? 0 : currentTime + candidateLyricOffset.value;
};

/** 歌词引擎当前是否已应用过有效的播放位置 */
let lyricHasTimelineTime = false;

/** 同步歌词引擎时间与右下角时间文案 */
const syncTimeline = (force = false, seek = false): void => {
  const currentTime = getTimelineCurrentTime();
  const total = trackTotalMs.value;
  const offset = candidateLyricOffset.value;
  if (currentTime === null) {
    currentTimeText.value = "";
    lastDisplayedSecond = -1;
    // 从有位置的候选切到无位置候选时把歌词引擎重置回起点，避免停留在旧位置
    if (lyricHasTimelineTime || seek) {
      lyricRef.value?.setCurrentTime(0, true);
      lyricHasTimelineTime = false;
    }
    return;
  }
  lyricHasTimelineTime = true;
  lyricRef.value?.setCurrentTime(currentTime + offset, seek);
  const displayedSecond = Math.floor(currentTime / 1000);
  // 强制刷新时也重算文案，保证 TimeFormat 设置切换即时生效
  if (displayedSecond !== lastDisplayedSecond || force) {
    // 推导时间随 TimeFormat 设置展示为「推导/总时长」，缺少总时长时只显示推导时间
    currentTimeText.value =
      total > 0
        ? formatTimePairFor(settings.player.timeFormat, currentTime, total)
        : formatTime(currentTime);
    lastDisplayedSecond = displayedSecond;
  }
};

const stopTimeline = (): void => {
  if (timelineRafId === 0) return;
  cancelAnimationFrame(timelineRafId);
  timelineRafId = 0;
};

const tickTimeline = (): void => {
  timelineRafId = 0;
  if (disposed || !lyricActive.value) return;
  syncTimeline();
  timelineRafId = requestAnimationFrame(tickTimeline);
};

const startTimeline = (): void => {
  if (disposed || timelineRafId !== 0 || !lyricActive.value) return;
  timelineRafId = requestAnimationFrame(tickTimeline);
};

/** 根据卡片可见状态启动或冻结歌词引擎与时间循环 */
const syncEngineActivity = (seek = false): void => {
  if (disposed) {
    stopTimeline();
    return;
  }
  if (!lyricActive.value) {
    stopTimeline();
    lyricRef.value?.freeze();
    return;
  }
  syncTimeline(true, seek);
  lyricRef.value?.resume();
  startTimeline();
};

/** 引擎就绪后同步当前时间与运行状态 */
const onLyricReady = (): void => {
  syncEngineActivity(true);
};

const handleVisibilityChange = (): void => {
  pageHidden.value = document.hidden;
};

watch(lyricActive, () => syncEngineActivity(true));

watch(
  [
    () => props.controlled,
    () => props.result.track.id,
    () => props.result.positionAtResult,
    () => props.result.resultTimestamp,
  ],
  () => {
    syncTimeline(true, true);
    startTimeline();
  },
);

watch([() => status.isPlaying, () => status.speed], () => {
  if (props.controlled) syncTimeline(true);
});

watch([() => settings.player.timeFormat, trackTotalMs], () => {
  syncTimeline(true);
});

watch(candidateLyricOffset, () => {
  if (lyricActive.value) syncTimeline(true, true);
});

watch(
  () => settings.lyric.engine,
  () => {
    lyricInitialTime.value = getLyricTime();
    nextTick(() => syncEngineActivity(true));
  },
);

useIntersectionObserver(cardRef, ([entry]) => {
  const visible = entry?.isIntersecting ?? false;
  if (visible === cardInViewport.value) return;
  cardInViewport.value = visible;
});

onMounted(() => {
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("lyric-enhancement:changed", handleEnhancementChanged);
  pageHidden.value = document.hidden;
  syncEngineActivity(true);
});

onBeforeUnmount(() => {
  disposed = true;
  loadToken += 1;
  renderToken += 1;
  cancelPendingEnhancement();
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  window.removeEventListener("lyric-enhancement:changed", handleEnhancementChanged);
  stopTimeline();
});

/** 跳转至候选歌曲的歌手页 */
const goArtist = (index: number): void => {
  const artist = props.result.track.artists[index];
  if (!artist?.id) return;
  navigateToArtist(artist.name, { source: props.result.track.source, artistId: artist.id });
};

/** 跳转至候选歌曲的专辑页 */
const goAlbum = (): void => {
  const album = props.result.track.album;
  if (!album?.id) return;
  navigateToAlbum(album.name, { source: props.result.track.source, albumId: album.id });
};
</script>

<template>
  <article
    ref="cardRef"
    class="group flex h-full flex-col overflow-hidden rounded-xl border-2 border-solid bg-surface-panel transition-[background-color,border-color] duration-200"
    :class="
      playing
        ? 'border-primary/40 bg-primary/10'
        : 'border-primary/12 hover:border-primary/25 hover:bg-on-surface/[0.025]'
    "
  >
    <div class="flex items-center gap-3 px-4 py-3">
      <button
        type="button"
        class="relative grid size-14 shrink-0 cursor-pointer place-items-stretch overflow-hidden rounded-lg border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
        :title="t('audioRecognition.play')"
        :aria-label="t('audioRecognition.play')"
        @click="emit('play')"
      >
        <SImg :src="result.track.cover" class="size-full" />
        <span
          class="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition-opacity group-hover:opacity-100"
        >
          <IconLucidePlay class="size-5 fill-current" />
        </span>
      </button>

      <div class="min-w-0 flex-1">
        <div class="truncate text-base font-medium" :class="playing ? 'text-primary' : ''">
          {{ result.track.title }}
        </div>
        <div class="mt-0.5 min-w-0 text-sm text-on-surface-variant/65">
          <span class="block truncate">
            <template
              v-for="(artist, artistIndex) in result.track.artists"
              :key="artist.id ?? artistIndex"
            >
              <button
                type="button"
                class="cursor-pointer border-0 bg-transparent p-0 text-left text-inherit transition-colors hover:text-on-surface disabled:cursor-default disabled:hover:text-inherit"
                :disabled="!artist.id"
                @click.stop="goArtist(artistIndex)"
              >
                {{ artist.name }}
              </button>
              <span v-if="artistIndex < result.track.artists.length - 1" class="mx-0.5 opacity-50">
                /
              </span>
            </template>
          </span>
          <button
            v-if="result.track.album?.name"
            type="button"
            class="mt-0.5 block min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left text-xs text-on-surface-variant/45 transition-colors hover:text-on-surface disabled:cursor-default disabled:hover:text-inherit"
            :disabled="!result.track.album.id"
            @click.stop="goAlbum"
          >
            {{ result.track.album.name }}
          </button>
        </div>
      </div>
    </div>

    <div
      class="relative mx-4 mb-1 mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-on-surface/[0.035]"
    >
      <div
        v-if="lyricLoading"
        class="flex flex-1 items-center justify-center gap-2 px-4 text-sm text-on-surface-variant/50"
      >
        <IconLucideLoaderCircle class="size-4 animate-spin" />
        {{ t("audioRecognition.lyricLoading") }}
      </div>
      <div
        v-else-if="lyricLines.length > 0"
        class="recognition-lyric-area pointer-events-none relative min-h-0 flex-1"
        :style="{
          fontSize: lyricFontSize,
          fontWeight: String(settings.lyric.fontWeight),
          fontFamily: settings.lyric.fontFamily || undefined,
          '--lp-credit-opacity': '1',
          '--lp-color': 'rgb(var(--s-on-surface))',
          '--lp-sub-font-size': lyricSubFontSize,
          '--lyric-font-zh': settings.lyric.fontFamilyChinese || undefined,
          '--lyric-font-ja': settings.lyric.fontFamilyJapanese || undefined,
          '--lyric-font-ko': settings.lyric.fontFamilyKorean || undefined,
          '--lyric-font-latin': settings.lyric.fontFamilyLatin || undefined,
          mixBlendMode: settings.lyric.lyricBlendMode,
        }"
      >
        <Lyrics
          ref="lyricRef"
          :lyric-lines="lyricLines"
          :initial-time="lyricInitialTime"
          :playing="lyricPlaying"
          :time-provider="getLyricTime"
          @ready="onLyricReady"
        >
          <template #bottom>
            <div
              v-if="lyricAuthors.length > 0"
              class="w-full flex flex-wrap items-center justify-start text-left text-[max(0.5em,10px)]"
            >
              <span class="text-on-surface-variant/40 select-none">
                {{ t("player.lyricCredit") }}
              </span>
              <template v-for="(author, idx) in lyricAuthors" :key="author">
                <span v-if="idx > 0" class="mx-0.5 text-on-surface-variant/30">,</span>
                <a
                  :href="`https://github.com/${author}`"
                  class="pointer-events-auto ml-1 cursor-pointer rounded-md px-1.5 py-0.5 text-on-surface-variant/50 transition-all duration-200 hover:bg-on-surface/10 hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55 active:scale-95"
                  @click.prevent.stop="openExternal(`https://github.com/${author}`)"
                >
                  {{ "@" + author }}
                </a>
              </template>
            </div>
          </template>
        </Lyrics>
      </div>
      <div
        v-else
        class="flex flex-1 items-center justify-center px-4 text-sm text-on-surface-variant/40"
      >
        {{ t("audioRecognition.noLyric") }}
      </div>
      <span
        v-if="!lyricLoading && lyricLines.length > 0"
        class="pointer-events-none absolute bottom-2 right-4 z-10 text-[11px] tabular-nums text-on-surface-variant/35"
      >
        {{ currentTimeText }}
      </span>
    </div>

    <div class="mx-4 mb-3 mt-1 flex shrink-0 items-center justify-evenly gap-0.5">
      <SButton
        variant="text"
        circle
        :size="28"
        :icon-size="16"
        :title="favoriteTitle"
        :aria-label="favoriteTitle"
        :disabled="!fav.isSupported(track)"
        @click="fav.toggle(track)"
      >
        <template #icon>
          <SIconSwap :active="fav.isLiked(track)">
            <template #on><IconMaterialSymbolsFavoriteRounded /></template>
            <template #off><IconMaterialSymbolsFavoriteOutlineRounded /></template>
          </SIconSwap>
        </template>
      </SButton>
      <SButton
        v-if="canAddToPlaylist"
        variant="text"
        circle
        :size="28"
        :icon-size="16"
        :title="addToPlaylistTitle"
        :aria-label="addToPlaylistTitle"
        @click="emit('addToPlaylist', track)"
      >
        <template #icon><IconLucideListPlus /></template>
      </SButton>
      <SButton
        v-if="canDownload"
        variant="text"
        circle
        :size="28"
        :icon-size="16"
        :title="t('songList.context.download')"
        :aria-label="t('songList.context.download')"
        @click="enqueueDownload(track)"
      >
        <template #icon><IconLucideDownload /></template>
      </SButton>
      <SButton
        variant="text"
        circle
        :size="28"
        :icon-size="16"
        :title="t('songList.context.searchSame')"
        :aria-label="t('songList.context.searchSame')"
        @click="searchSame"
      >
        <template #icon><IconLucideSearch /></template>
      </SButton>
      <SButton
        v-if="canWatchMv"
        variant="text"
        circle
        :size="28"
        :icon-size="16"
        :title="t('songList.context.watchMv')"
        :aria-label="t('songList.context.watchMv')"
        @click="navigateToVideo(track.mv)"
      >
        <template #icon><IconLucideClapperboard /></template>
      </SButton>
    </div>
  </article>
</template>

<style scoped>
.recognition-lyric-area {
  filter: drop-shadow(0px 4px 6px rgba(0, 0, 0, 0.2));
  mask: linear-gradient(
    180deg,
    hsla(0, 0%, 100%, 0) 0,
    hsla(0, 0%, 100%, 0.6) 5%,
    #fff 10%,
    #fff 75%,
    hsla(0, 0%, 100%, 0.6) 85%,
    hsla(0, 0%, 100%, 0) 100%
  );
}
</style>
