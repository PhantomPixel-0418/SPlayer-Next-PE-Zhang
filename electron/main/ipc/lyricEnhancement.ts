import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";
import { buildLyricVersionKey } from "@shared/utils/lyricEnhancement";
import { enhanceLyrics, clearLyricEnhancementCache } from "@main/services/lyricEnhancement";
import * as nowPlaying from "@main/services/nowPlaying";

/** 在途增强请求上限，容量满时拒绝新请求，避免取消其他调用方任务 */
const MAX_ACTIVE_REQUESTS = 64;

/** 已登记的增强请求及其发起方 */
interface ActiveRequest {
  controller: AbortController;
  owner: number;
}

const activeRequests = new Map<string, ActiveRequest>();

/**
 * 取消指定所有者名下的在途增强请求
 * @param requestId - 请求标识
 * @param owner - 发起请求的 WebContents 标识
 * @returns 是否找到并取消了请求
 */
const cancelOwnedRequest = (requestId: string, owner: number): boolean => {
  const entry = activeRequests.get(requestId);
  if (!entry || entry.owner !== owner) return false;
  activeRequests.delete(requestId);
  entry.controller.abort();
  return true;
};

/**
 * 判断增强请求是否对应当前播放的曲目与歌词版本
 * @param request - 歌词增强请求
 * @returns 是否与主进程保存的当前播放歌词版本一致
 */
const isCurrentPlaybackRequest = (request: LyricEnhancementRequest): boolean => {
  if (!request || typeof request !== "object" || typeof request.versionKey !== "string")
    return false;
  const snapshot = nowPlaying.snapshot();
  if (!snapshot.track || !snapshot.source) return false;
  return request.versionKey === buildLyricVersionKey(snapshot.track, snapshot.source);
};

/**
 * 登记并执行歌词增强请求，请求类别仅由主进程按通道与当前播放状态核定
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @param requestId - 可选的调用方请求标识
 * @param preview - 是否来自识曲候选预览通道
 * @returns 增强后的歌词及警告
 */
const handleEnhance = async (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
  requestId: unknown,
  preview: boolean,
) => {
  const owner = event.sender.id;
  const id =
    typeof requestId === "string" && requestId.length > 0 && requestId.length <= 128
      ? requestId
      : null;
  let entry: ActiveRequest | undefined;
  if (id) {
    const existing = activeRequests.get(id);
    if (existing && existing.owner !== owner) {
      throw new Error("歌词增强请求标识冲突");
    }
    if (existing) cancelOwnedRequest(id, owner);
    if (activeRequests.size >= MAX_ACTIVE_REQUESTS) {
      throw new Error("歌词增强请求过多，请稍后重试");
    }
    entry = { controller: new AbortController(), owner };
    activeRequests.set(id, entry);
  }
  try {
    return await enhanceLyrics(request, entry?.controller.signal, {
      preview: preview || !isCurrentPlaybackRequest(request),
    });
  } finally {
    if (id && entry && activeRequests.get(id) === entry) activeRequests.delete(id);
  }
};

/** 注册歌词展示增强接口 */
export const registerLyricEnhancementIpc = (): void => {
  ipcMain.handle(
    "lyricEnhancement:enhance",
    (event, request: LyricEnhancementRequest, requestId?: unknown) =>
      handleEnhance(event, request, requestId, false),
  );
  ipcMain.handle(
    "lyricEnhancement:preview",
    (event, request: LyricEnhancementRequest, requestId?: unknown) =>
      handleEnhance(event, request, requestId, true),
  );
  ipcMain.on("lyricEnhancement:cancel", (event, requestId: unknown) => {
    if (typeof requestId === "string" && requestId) {
      cancelOwnedRequest(requestId, event.sender.id);
    }
  });
  ipcMain.handle("lyricEnhancement:clearCache", clearLyricEnhancementCache);
};
