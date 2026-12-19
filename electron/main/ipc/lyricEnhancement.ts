import { ipcMain } from "electron";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";
import { enhanceLyrics, clearLyricEnhancementCache } from "@main/services/lyricEnhancement";

/** 在途增强请求上限，超过时取消最旧任务，避免调用方异常退出后积累 */
const MAX_ACTIVE_REQUESTS = 64;
const activeRequests = new Map<string, AbortController>();

/**
 * 取消指定在途增强请求
 * @param requestId - 请求标识
 */
const cancelActiveRequest = (requestId: string): void => {
  const controller = activeRequests.get(requestId);
  if (!controller) return;
  activeRequests.delete(requestId);
  controller.abort();
};

/** 注册歌词展示增强接口 */
export const registerLyricEnhancementIpc = (): void => {
  ipcMain.handle(
    "lyricEnhancement:enhance",
    async (_event, request: LyricEnhancementRequest, requestId?: unknown) => {
      const id =
        typeof requestId === "string" && requestId.length > 0 && requestId.length <= 128
          ? requestId
          : null;
      let controller: AbortController | undefined;
      if (id) {
        cancelActiveRequest(id);
        if (activeRequests.size >= MAX_ACTIVE_REQUESTS) {
          const oldest = activeRequests.keys().next().value;
          if (oldest) cancelActiveRequest(oldest);
        }
        controller = new AbortController();
        activeRequests.set(id, controller);
      }
      try {
        return await enhanceLyrics(request, controller?.signal);
      } finally {
        if (id && controller && activeRequests.get(id) === controller) activeRequests.delete(id);
      }
    },
  );
  ipcMain.on("lyricEnhancement:cancel", (_event, requestId: unknown) => {
    if (typeof requestId === "string" && requestId) cancelActiveRequest(requestId);
  });
  ipcMain.handle("lyricEnhancement:clearCache", clearLyricEnhancementCache);
};
