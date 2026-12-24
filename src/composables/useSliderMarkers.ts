import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import { computeHorizontalShift } from "@/components/ui/floating";
import { computeMarkerCenter, type SliderMarker } from "@/components/ui/sliderMarker";

/** 刻度宽度，需与样式保持一致 */
const MARKER_TICK_WIDTH = 2;
/** 提示与视口边缘保持的最小距离 */
const TIP_VIEWPORT_PADDING = 8;

/** 滑块吸附点交互配置 */
interface UseSliderMarkersOptions {
  /** 当前吸附点列表 */
  markers: () => SliderMarker[] | undefined;
  /** 最小值 */
  min: () => number;
  /** 最大值 */
  max: () => number;
  /** 轨道元素，用于测量宽度并监听尺寸变化 */
  trackRef: Ref<HTMLElement | undefined>;
  /** 提示定位的锚点元素 */
  anchorRef: Ref<HTMLElement | undefined>;
  /** 提示内容元素 getter，用于测量宽度 */
  tipRef: () => HTMLElement | undefined;
  /** 是否允许显示提示，例如进度条未隐藏且不在拖拽中 */
  tipEnabled: () => boolean;
}

/**
 * 管理滑块吸附点的悬停身份、提示避让与刻度设备像素对齐
 * @param options - 吸附点数据、取值边界与元素引用
 * @returns 吸附点渲染与交互所需的响应式状态和方法
 */
export const useSliderMarkers = (options: UseSliderMarkersOptions) => {
  /**
   * 生成吸附点身份键，标记数组替换后仍按位置与内容保留悬停
   * @param marker - 吸附点
   * @param index - 吸附点在当前列表中的下标
   * @returns 身份键
   */
  const markerKey = (marker: SliderMarker, index: number): string =>
    `${index}:${marker.value}:${marker.label}`;

  /** 当前悬停吸附点的身份键，通过键关联最新列表而不是持有对象引用 */
  const hoveredMarkerKey = ref<string | null>(null);
  /** 当前键盘聚焦吸附点的身份键，失去悬停时回退展示 */
  const focusedMarkerKey = ref<string | null>(null);

  /**
   * 按身份键在当前列表中查找吸附点
   * @param key - 吸附点身份键
   * @returns 匹配的吸附点，列表重建或已移除时返回 null
   */
  const findMarkerByKey = (key: string | null): SliderMarker | null =>
    key === null
      ? null
      : (options.markers()?.find((marker, index) => markerKey(marker, index) === key) ?? null);

  /** 当前激活的吸附点（优先悬停，其次键盘焦点），始终从最新 markers 派生 */
  const hoveredMarker = computed(
    () => findMarkerByKey(hoveredMarkerKey.value) ?? findMarkerByKey(focusedMarkerKey.value),
  );

  /**
   * 记录悬停吸附点，通过身份键关联最新列表
   * @param marker - 吸附点
   * @param index - 吸附点在当前列表中的下标
   */
  const setHoveredMarker = (marker: SliderMarker, index: number): void => {
    hoveredMarkerKey.value = markerKey(marker, index);
  };

  /** 清除悬停吸附点，避免列表移除后残留提示 */
  const clearHoveredMarker = (): void => {
    hoveredMarkerKey.value = null;
  };

  /**
   * 记录键盘聚焦的吸附点，使键盘用户也能查看详情
   * @param marker - 吸附点
   * @param index - 吸附点在当前列表中的下标
   */
  const setFocusedMarker = (marker: SliderMarker, index: number): void => {
    focusedMarkerKey.value = markerKey(marker, index);
  };

  /** 清除键盘聚焦的吸附点，避免失焦后残留提示 */
  const clearFocusedMarker = (): void => {
    focusedMarkerKey.value = null;
  };

  /**
   * 把吸附点值换算为轨道范围内的百分比
   * @param value - 吸附点对应的时间或数值
   * @returns 0 到 100 的百分比
   */
  const markerPercent = (value: number): number => {
    const span = options.max() - options.min();
    if (span <= 0) return 0;
    return Math.max(0, Math.min(100, ((value - options.min()) / span) * 100));
  };

  /** 吸附点所在轨道宽度 */
  const markerTrackWidth = ref(0);
  /** 当前设备像素比，缩放比变化时触发刻度重新对齐 */
  const markerDevicePixelRatio = ref(window.devicePixelRatio || 1);
  let markerResizeObserver: ResizeObserver | null = null;
  let markerDprMediaQuery: MediaQueryList | null = null;

  /** 同步轨道宽度，供刻度按设备像素对齐 */
  const syncMarkerTrackWidth = (): void => {
    markerTrackWidth.value = options.trackRef.value?.clientWidth ?? 0;
  };

  /** 重新观察当前轨道元素，适配方向切换等重建场景 */
  const observeMarkerTrack = (): void => {
    markerResizeObserver?.disconnect();
    markerResizeObserver = null;
    syncMarkerTrackWidth();
    const track = options.trackRef.value;
    if (!track || typeof ResizeObserver === "undefined") return;
    markerResizeObserver = new ResizeObserver(syncMarkerTrackWidth);
    markerResizeObserver.observe(track);
  };

  /** 监听当前缩放比的媒体查询变化，兼容跨显示器拖动 */
  const observeDevicePixelRatio = (): void => {
    markerDprMediaQuery?.removeEventListener("change", syncDevicePixelRatio);
    markerDprMediaQuery = null;
    if (typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (typeof mediaQuery.addEventListener !== "function") return;
    mediaQuery.addEventListener("change", syncDevicePixelRatio);
    markerDprMediaQuery = mediaQuery;
  };

  /** 同步设备像素比，变化后重新监听新的缩放比 */
  const syncDevicePixelRatio = (): void => {
    const nextDpr = window.devicePixelRatio || 1;
    if (nextDpr === markerDevicePixelRatio.value) return;
    markerDevicePixelRatio.value = nextDpr;
    observeDevicePixelRatio();
  };

  /**
   * 计算吸附点容器的左侧位置
   * @param value - 吸附点对应的时间或数值
   * @returns CSS 位置值
   */
  const markerLeft = (value: number): string => {
    const width = markerTrackWidth.value;
    if (width <= 0) return `clamp(1px, ${markerPercent(value)}%, calc(100% - 1px))`;
    return `${computeMarkerCenter({
      percent: markerPercent(value),
      trackWidth: width,
      tickWidth: MARKER_TICK_WIDTH,
      dpr: markerDevicePixelRatio.value,
    })}px`;
  };

  /** 吸附点提示是否可见 */
  const markerTipVisible = computed(() => options.tipEnabled() && hoveredMarker.value !== null);

  /** 吸附点提示为避免贴边溢出的水平修正量 */
  const markerTipShift = ref(0);
  let markerTipFrame = 0;

  /** 用 rAF 延后测量提示宽度，挂载后才能计算贴边避让偏移 */
  const updateMarkerTipShift = (): void => {
    if (!markerTipVisible.value || !hoveredMarker.value) {
      if (markerTipFrame) {
        cancelAnimationFrame(markerTipFrame);
        markerTipFrame = 0;
      }
      markerTipShift.value = 0;
      return;
    }

    if (markerTipFrame) cancelAnimationFrame(markerTipFrame);
    markerTipFrame = requestAnimationFrame(() => {
      markerTipFrame = 0;
      const anchor = options.anchorRef.value;
      const content = options.tipRef();
      const marker = hoveredMarker.value;
      if (!anchor || !content || !marker) return;

      const rect = anchor.getBoundingClientRect();
      markerTipShift.value = computeHorizontalShift({
        anchorX: rect.left + (rect.width * markerPercent(marker.value)) / 100,
        contentWidth: content.offsetWidth,
        viewportWidth: window.innerWidth,
        padding: TIP_VIEWPORT_PADDING,
      });
    });
  };

  watch([markerTipVisible, hoveredMarker], updateMarkerTipShift, { flush: "post" });

  /** 窗口尺寸或缩放变化时同步像素比并重新计算提示避让 */
  const handleWindowResize = (): void => {
    syncDevicePixelRatio();
    updateMarkerTipShift();
  };

  onMounted(() => {
    markerDevicePixelRatio.value = window.devicePixelRatio || 1;
    observeDevicePixelRatio();
    observeMarkerTrack();
    window.addEventListener("resize", handleWindowResize);
  });

  watch(options.trackRef, observeMarkerTrack, { flush: "post" });

  onBeforeUnmount(() => {
    window.removeEventListener("resize", handleWindowResize);
    markerDprMediaQuery?.removeEventListener("change", syncDevicePixelRatio);
    markerDprMediaQuery = null;
    markerResizeObserver?.disconnect();
    markerResizeObserver = null;
    if (markerTipFrame) cancelAnimationFrame(markerTipFrame);
  });

  return {
    hoveredMarker,
    setHoveredMarker,
    clearHoveredMarker,
    setFocusedMarker,
    clearFocusedMarker,
    markerKey,
    markerPercent,
    markerLeft,
    markerTipVisible,
    markerTipShift,
  };
};
