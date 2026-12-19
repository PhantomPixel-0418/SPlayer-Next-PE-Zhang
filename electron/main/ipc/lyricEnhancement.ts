import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { LyricLine } from "lyric-kit";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";
import { buildLyricVersionKey } from "@shared/utils/lyricEnhancement";
import { enhanceLyrics, clearLyricEnhancementCache } from "@main/services/lyricEnhancement";
import * as nowPlaying from "@main/services/nowPlaying";
import { getMainWindow } from "@main/window";

/** 播放器增强请求登记上限，独立于预览防止后者占满播放器预留 */
const MAX_ACTIVE_PLAYER_REQUESTS = 32;

/** 预览增强请求登记上限，与播放器登记分开计数 */
const MAX_ACTIVE_PREVIEW_REQUESTS = 32;

/** 已登记的增强请求、发起方及核定类别 */
interface ActiveRequest {
  controller: AbortController;
  owner: number;
  preview: boolean;
}

/** 发起方销毁监听，用于取消其名下尚未完成的增强请求 */
interface OwnerLifecycle {
  sender: WebContents;
  onDestroyed: () => void;
}

const activeRequests = new Map<string, ActiveRequest>();
const ownerLifecycles = new Map<number, OwnerLifecycle>();

/**
 * 发起方已无在途登记时移除其销毁监听
 * @param owner - 发起请求的 WebContents 标识
 */
const releaseOwner = (owner: number): void => {
  for (const entry of activeRequests.values()) {
    if (entry.owner === owner) return;
  }
  const lifecycle = ownerLifecycles.get(owner);
  if (!lifecycle) return;
  ownerLifecycles.delete(owner);
  if (!lifecycle.sender.isDestroyed()) {
    lifecycle.sender.removeListener("destroyed", lifecycle.onDestroyed);
  }
};

/**
 * 为发起方登记销毁监听，渲染进程异常退出时取消其全部在途请求
 * @param sender - 发起请求的 WebContents
 * @param owner - 发起请求的 WebContents 标识
 */
const trackOwner = (sender: WebContents, owner: number): void => {
  if (ownerLifecycles.has(owner)) return;
  const onDestroyed = (): void => {
    ownerLifecycles.delete(owner);
    for (const [requestId, entry] of activeRequests) {
      if (entry.owner !== owner) continue;
      activeRequests.delete(requestId);
      entry.controller.abort();
    }
  };
  sender.once("destroyed", onDestroyed);
  ownerLifecycles.set(owner, { sender, onDestroyed });
};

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
  releaseOwner(owner);
  return true;
};

/**
 * 判断请求正文的歌词内容与时间轴是否与当前播放快照一致
 * @param lines - 请求携带的歌词行
 * @param snapshotLyric - 主进程保存的当前歌词行
 * @returns 歌词文本、时间轴与词语结构是否一致
 */
const hasSameLyricBody = (
  lines: LyricEnhancementRequest["lines"],
  snapshotLyric: LyricLine[],
): boolean => {
  if (!Array.isArray(lines) || lines.length !== snapshotLyric.length) return false;
  return lines.every((line, index) => {
    const current = snapshotLyric[index];
    if (
      line.startTime !== current.startTime ||
      line.endTime !== current.endTime ||
      line.language !== current.language ||
      line.isBG !== current.isBG ||
      line.isDuet !== current.isDuet ||
      line.translatedLyric !== current.translatedLyric ||
      line.romanLyric !== current.romanLyric ||
      line.words.length !== current.words.length
    ) {
      return false;
    }
    return line.words.every((word, wordIndex) => {
      const currentWord = current.words[wordIndex];
      return (
        word.word === currentWord.word &&
        word.startTime === currentWord.startTime &&
        word.endTime === currentWord.endTime &&
        word.romanWord === currentWord.romanWord
      );
    });
  });
};

/**
 * 判断增强请求是否来自主窗口且对应当前播放的曲目、歌词版本与正文
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @returns 是否由当前播放实例发起
 */
const isCurrentPlaybackRequest = (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
): boolean => {
  if (!request || typeof request !== "object" || typeof request.versionKey !== "string")
    return false;
  const mainWindow = getMainWindow();
  if (!mainWindow || mainWindow.webContents !== event.sender) return false;
  const snapshot = nowPlaying.snapshot();
  if (!snapshot.track || !snapshot.source) return false;
  if (request.versionKey !== buildLyricVersionKey(snapshot.track, snapshot.source)) return false;
  return hasSameLyricBody(request.lines, snapshot.lyric);
};

/**
 * 登记并执行歌词增强请求，请求类别仅由主进程按发起方、请求正文与当前播放状态核定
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
  let id: string | null = null;
  if (requestId !== undefined) {
    if (typeof requestId !== "string" || !requestId || requestId.length > 128) {
      throw new Error("歌词增强请求标识无效");
    }
    id = requestId;
  }
  const previewCategory = preview || !isCurrentPlaybackRequest(event, request);
  let entry: ActiveRequest | undefined;
  if (id) {
    const existing = activeRequests.get(id);
    if (existing && existing.owner !== owner) {
      throw new Error("歌词增强请求标识冲突");
    }
    if (existing) cancelOwnedRequest(id, owner);
    const limit = previewCategory ? MAX_ACTIVE_PREVIEW_REQUESTS : MAX_ACTIVE_PLAYER_REQUESTS;
    let categoryCount = 0;
    for (const active of activeRequests.values()) {
      if (active.preview === previewCategory) categoryCount += 1;
    }
    if (categoryCount >= limit) {
      throw new Error("歌词增强请求过多，请稍后重试");
    }
    trackOwner(event.sender, owner);
    entry = { controller: new AbortController(), owner, preview: previewCategory };
    activeRequests.set(id, entry);
  }
  try {
    return await enhanceLyrics(request, entry?.controller.signal, {
      preview: previewCategory,
    });
  } finally {
    if (id && entry && activeRequests.get(id) === entry) {
      activeRequests.delete(id);
      releaseOwner(owner);
    }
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
