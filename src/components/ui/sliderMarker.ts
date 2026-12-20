/** 进度条吸附点 */
export interface SliderMarker {
  /** 位置值，与滑块的 min/max 同单位 */
  value: number;
  /** 悬浮提示的主文本 */
  label: string;
  /** 悬浮提示的补充信息 */
  description?: string;
}
