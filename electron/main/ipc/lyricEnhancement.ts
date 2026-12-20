import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { LyricLine } from "lyric-kit";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";
import { buildLyricVersionKey } from "@shared/utils/lyricEnhancement";
import {
  enhanceLyrics,
  clearLyricEnhancementCache,
  type LyricEnhancementCategory,
} from "@main/services/lyricEnhancement";
import * as nowPlaying from "@main/services/nowPlaying";
import { getMainWindow } from "@main/window";

/** 各请求类别允许登记的在途请求上限 */
const REQUEST_LIMITS: Record<LyricEnhancementCategory, number> = {
  player: 32,
  preview: 32,
  preheat: 8,
};

/** 已登记的增强请求、发起方及核定类别 */
interface ActiveRequest {
  controller: AbortController;
  owner: number;
  category: LyricEnhancementCategory;
}

/** 发起方生命周期监听，用于在销毁、崩溃或重载导航时取消其名下增强请求 */
interface OwnerLifecycle {
  sender: WebContents;
  listeners: Array<{ event: string; handler: (...args: unknown[]) => void }>;
}

const activeRequests = new Map<string, ActiveRequest>();
const ownerLifecycles = new Map<number, OwnerLifecycle>();

/**
 * 移除发起方生命周期监听
 * @param owner - 发起请求的 WebContents 标识
 */
const detachOwnerListeners = (owner: number): void => {
  const lifecycle = ownerLifecycles.get(owner);
  if (!lifecycle) return;
  ownerLifecycles.delete(owner);
  if (lifecycle.sender.isDestroyed()) return;
  const removable = lifecycle.sender as unknown as {
    removeListener(event: string, listener: (...args: unknown[]) => void): void;
  };
  for (const { event, handler } of lifecycle.listeners) {
    removable.removeListener(event, handler);
  }
};

/**
 * 发起方已无在途登记时移除其生命周期监听
 * @param owner - 发起请求的 WebContents 标识
 */
const releaseOwner = (owner: number): void => {
  for (const entry of activeRequests.values()) {
    if (entry.owner === owner) return;
  }
  detachOwnerListeners(owner);
};

/**
 * 取消指定发起方名下全部在途增强请求
 * @param owner - 发起请求的 WebContents 标识
 */
const invalidateOwner = (owner: number): void => {
  detachOwnerListeners(owner);
  for (const [requestId, entry] of activeRequests) {
    if (entry.owner !== owner) continue;
    activeRequests.delete(requestId);
    entry.controller.abort();
  }
};

/**
 * 为发起方登记销毁、崩溃与重载导航监听，页面失效时取消其全部在途请求
 * @param sender - 发起请求的 WebContents
 * @param owner - 发起请求的 WebContents 标识
 */
const trackOwner = (sender: WebContents, owner: number): void => {
  if (ownerLifecycles.has(owner)) return;
  const onDestroyed = (): void => invalidateOwner(owner);
  const onRenderGone = (): void => invalidateOwner(owner);
  const onNavigate = (...args: unknown[]): void => {
    const inPlace = args[2] === true;
    const isMainFrame = args[3] === true;
    if (isMainFrame && !inPlace) invalidateOwner(owner);
  };
  sender.once("destroyed", onDestroyed);
  sender.on("render-process-gone", onRenderGone);
  sender.on("did-start-navigation", onNavigate);
  ownerLifecycles.set(owner, {
    sender,
    listeners: [
      { event: "destroyed", handler: onDestroyed },
      { event: "render-process-gone", handler: onRenderGone },
      { event: "did-start-navigation", handler: onNavigate },
    ],
  });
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
 * 当前播放曲目以主进程播放器实际成功加载的权威元数据为准，不信任渲染端展示快照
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
  const loaded = nowPlaying.getAuthoritativeTrack();
  const snapshot = nowPlaying.snapshot();
  if (!loaded || !snapshot.track || !snapshot.source) return false;
  if (
    loaded.source !== snapshot.track.source ||
    loaded.id !== snapshot.track.id ||
    loaded.serverId !== snapshot.track.serverId ||
    loaded.serverRevision !== snapshot.track.serverRevision
  ) {
    return false;
  }
  if (request.versionKey !== buildLyricVersionKey(snapshot.track, snapshot.source)) return false;
  return hasSameLyricBody(request.lines, snapshot.lyric);
};

/**
 * 登记并执行歌词增强请求，请求类别仅由主进程按通道、发起方与当前播放状态核定
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @param requestId - 可选的调用方请求标识
 * @param requested - 调用通道请求的类别
 * @returns 增强后的歌词及警告
 */
const handleEnhance = async (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
  requestId: unknown,
  requested: LyricEnhancementCategory,
) => {
  const owner = event.sender.id;
  let id: string | null = null;
  if (requestId !== undefined) {
    if (typeof requestId !== "string" || !requestId || requestId.length > 128) {
      throw new Error("歌词增强请求标识无效");
    }
    id = requestId;
  }
  if (requested === "preheat" && !id) throw new Error("歌词增强请求标识无效");
  let category: LyricEnhancementCategory = "preview";
  if (requested === "player" && isCurrentPlaybackRequest(event, request)) {
    category = "player";
  } else if (requested === "preheat") {
    const mainWindow = getMainWindow();
    if (mainWindow?.webContents === event.sender) category = "preheat";
  }
  let entry: ActiveRequest | undefined;
  if (id) {
    const existing = activeRequests.get(id);
    if (existing && existing.owner !== owner) {
      throw new Error("歌词增强请求标识冲突");
    }
    if (existing) cancelOwnedRequest(id, owner);
    const limit = REQUEST_LIMITS[category];
    let categoryCount = 0;
    for (const active of activeRequests.values()) {
      if (active.category === category) categoryCount += 1;
    }
    if (categoryCount >= limit) {
      throw new Error("歌词增强请求过多，请稍后重试");
    }
    trackOwner(event.sender, owner);
    entry = { controller: new AbortController(), owner, category };
    activeRequests.set(id, entry);
  }
  try {
    return await enhanceLyrics(request, entry?.controller.signal, { category });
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
      handleEnhance(event, request, requestId, "player"),
  );
  ipcMain.handle(
    "lyricEnhancement:preview",
    (event, request: LyricEnhancementRequest, requestId?: unknown) =>
      handleEnhance(event, request, requestId, "preview"),
  );
  ipcMain.handle(
    "lyricEnhancement:preheat",
    (event, request: LyricEnhancementRequest, requestId?: unknown) =>
      handleEnhance(event, request, requestId, "preheat"),
  );
  ipcMain.on("lyricEnhancement:cancel", (event, requestId: unknown) => {
    if (typeof requestId === "string" && requestId) {
      cancelOwnedRequest(requestId, event.sender.id);
    }
  });
  ipcMain.handle("lyricEnhancement:clearCache", clearLyricEnhancementCache);
};
