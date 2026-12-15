import type { BrowserWindow } from "electron";

/**
 * 判断窗口是否实际展示给用户
 * @param win - 待检查的窗口
 * @returns 窗口未销毁、未隐藏且未最小化时为 true
 */
export const isWindowShown = (win: BrowserWindow): boolean =>
  !win.isDestroyed() && win.isVisible() && !win.isMinimized();
