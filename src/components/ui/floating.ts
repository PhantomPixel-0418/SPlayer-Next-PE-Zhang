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
