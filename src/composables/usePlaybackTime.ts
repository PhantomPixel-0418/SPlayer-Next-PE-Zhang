import { useDocumentVisibility } from "@vueuse/core";
import { getCurrentTime, getDuration, isPlaying } from "@/services/playback";

/**
 * 高频播放时间 composable
 *
 * 通过 RAF 循环读取非响应式时间源，不触发 Vue 响应式系统。
 * 页面隐藏时暂停循环，恢复可见后仅在仍请求运行时重启。
 *
 * @param onTick 每帧回调，接收当前播放位置（毫秒，整数）和总时长（毫秒，整数）
 * @returns { start, stop } 手动控制 RAF 循环
 */
export const usePlaybackTime = (
  onTick: (currentMs: number, durationMs: number, playing: boolean) => void,
): { start: () => void; stop: () => void } => {
  const visibility = useDocumentVisibility();
  let rafId: number | null = null;
  let wanted = false;

  const cancel = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const schedule = (): void => {
    if (rafId !== null || !wanted || visibility.value !== "visible") return;
    rafId = requestAnimationFrame(tick);
  };

  const tick = (): void => {
    rafId = null;
    if (!wanted || visibility.value !== "visible") return;
    onTick(Math.round(getCurrentTime()), Math.round(getDuration()), isPlaying());
    schedule();
  };

  watch(visibility, (value) => {
    if (value === "visible") schedule();
    else cancel();
  });

  const start = (): void => {
    wanted = true;
    schedule();
  };

  const stop = (): void => {
    wanted = false;
    cancel();
  };

  onUnmounted(stop);

  return { start, stop };
};
