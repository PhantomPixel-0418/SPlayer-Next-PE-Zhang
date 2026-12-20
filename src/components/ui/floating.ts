/** 水平浮动内容避让参数 */
export interface HorizontalShiftOptions {
  /** 锚点相对视口左侧的位置 */
  anchorX: number;
  /** 浮动内容宽度 */
  contentWidth: number;
  /** 视口宽度 */
  viewportWidth: number;
  /** 距视口边缘的最小留白 */
  padding: number;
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

/**
 * 将刻度左缘对齐到设备像素，避免不同位置渲染出不同宽度
 * @param options - 百分比位置、轨道宽度、刻度宽度与设备像素比
 * @returns 标记容器中心相对轨道左侧的位置
 */
export const computeMarkerCenter = ({
  percent,
  trackWidth,
  tickWidth,
  dpr,
}: MarkerCenterOptions): number => {
  const rawTickLeft = (percent / 100) * trackWidth - tickWidth / 2;
  const snappedTickLeft = Math.round(rawTickLeft * dpr) / dpr;
  const clampedTickLeft = Math.min(Math.max(1, trackWidth - 1), Math.max(1, snappedTickLeft));
  return clampedTickLeft + tickWidth / 2;
};

/**
 * 计算水平浮层为留在视口内需要的偏移
 * @param options - 锚点、内容宽度与视口参数
 * @returns 需要应用到 translateX 的修正量
 */
export const computeHorizontalShift = ({
  anchorX,
  contentWidth,
  viewportWidth,
  padding,
}: HorizontalShiftOptions): number => {
  const left = anchorX - contentWidth / 2;
  const right = anchorX + contentWidth / 2;
  const minLeft = padding;
  const maxRight = viewportWidth - padding;

  if (left < minLeft) return minLeft - left;
  if (right > maxRight) return maxRight - right;
  return 0;
};
