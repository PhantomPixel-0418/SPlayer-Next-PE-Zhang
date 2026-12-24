/** 进度条吸附点 */
export interface SliderMarker {
  /** 位置值，与滑块的 min/max 同单位 */
  value: number;
  /** 悬浮提示的主文本 */
  label: string;
  /** 悬浮提示的补充信息 */
  description?: string;
}

/** 刻度标记对齐参数 */
export interface MarkerCenterOptions {
  /** 标记在轨道上的百分比位置 */
  percent: number;
  /** 轨道宽度 */
  trackWidth: number;
  /** 刻度宽度 */
  tickWidth: number;
  /** 设备像素比 */
  dpr: number;
}

/** 刻度与轨道边缘保持的最小间距 */
const MARKER_EDGE_MARGIN = 1;

/**
 * 生成吸附点的可访问名称
 * @param marker - 吸附点
 * @returns 供读屏器朗读的名称
 */
export const getMarkerAriaLabel = (marker: SliderMarker): string =>
  marker.description ? `${marker.label} · ${marker.description}` : marker.label;

/**
 * 将刻度左缘对齐到设备像素，并保持在轨道内
 * @param options - 百分比位置、轨道宽度、刻度宽度与设备像素比
 * @returns 标记容器中心相对轨道左侧的位置
 */
export const computeMarkerCenter = ({
  percent,
  trackWidth,
  tickWidth,
  dpr,
}: MarkerCenterOptions): number => {
  if (trackWidth <= tickWidth + MARKER_EDGE_MARGIN * 2) return trackWidth / 2;
  const rawTickLeft = (percent / 100) * trackWidth - tickWidth / 2;
  const snappedTickLeft = Math.round(rawTickLeft * dpr) / dpr;
  const minTickLeft = Math.ceil(MARKER_EDGE_MARGIN * dpr) / dpr;
  const maxTickLeft = Math.floor((trackWidth - MARKER_EDGE_MARGIN - tickWidth) * dpr) / dpr;
  const clampedTickLeft = Math.min(Math.max(minTickLeft, snappedTickLeft), maxTickLeft);
  return clampedTickLeft + tickWidth / 2;
};
