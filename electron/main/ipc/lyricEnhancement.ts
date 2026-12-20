import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { LyricLine } from "lyric-kit";
import type { Track } from "@shared/types/player";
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

/** 等待原生播放器启动权威加载的宽限时长，超时仍无加载则按预览处理 */
const AUTHORITATIVE_WAIT_GRACE_MS = 500;
/** 等待权威加载期间请求被取消的错误文案 */
const CANCELLED_ENHANCEMENT_ERROR = "歌词增强请求已取消";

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
 * 判断事件是否来自主窗口
 * @param event - IPC 调用事件
 * @returns 发起方是否为主窗口渲染进程
 */
const isMainWindowSender = (event: IpcMainInvokeEvent): boolean => {
  const mainWindow = getMainWindow();
  return !!mainWindow && mainWindow.webContents === event.sender;
};

/**
 * 比较主进程记录与渲染端展示的曲目身份字段是否一致
 * @param first - 第一个曲目
 * @param second - 第二个曲目
 * @returns 曲目来源、标识与版本是否一致
 */
const sameTrackIdentity = (first: Track, second: Track): boolean =>
  first.source === second.source &&
  first.id === second.id &&
  first.serverId === second.serverId &&
  first.serverRevision === second.serverRevision;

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
  if (!isMainWindowSender(event)) return false;
  const loaded = nowPlaying.getAuthoritativeTrack();
  const snapshot = nowPlaying.snapshot();
  if (!loaded || !snapshot.track || !snapshot.source) return false;
  if (!sameTrackIdentity(loaded, snapshot.track)) return false;
  if (request.versionKey !== buildLyricVersionKey(snapshot.track, snapshot.source)) return false;
  return hasSameLyricBody(request.lines, snapshot.lyric);
};

/**
 * 同步判定播放器通道的增强类别
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @returns 可立即确定的类别，需要等待新曲权威加载完成时返回 null
 */
const resolvePlaybackCategoryImmediately = (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
): LyricEnhancementCategory | null => {
  if (isCurrentPlaybackRequest(event, request)) return "player";
  if (!isMainWindowSender(event)) return "preview";
  const snapshot = nowPlaying.snapshot();
  if (!snapshot.track) return "preview";
  const loaded = nowPlaying.getAuthoritativeTrack();
  // 权威曲目已与展示曲目一致却不匹配版本或正文时应按预览处理，不再等待加载
  if (loaded && sameTrackIdentity(loaded, snapshot.track)) return "preview";
  return null;
};

/**
 * 在渲染端歌词先于原生加载提交时等待权威曲目更新，再核定播放器增强类别
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @param signal - 请求取消信号
 * @returns 权威加载完成或宽限期结束后核定的类别
 */
const waitForPlaybackCategory = (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
  signal: AbortSignal,
): Promise<LyricEnhancementCategory> => {
  if (signal.aborted) return Promise.reject(new Error(CANCELLED_ENHANCEMENT_ERROR));
  return new Promise((resolve, reject) => {
    let settled = false;
    let sawLoading = nowPlaying.isAuthoritativeLoadInFlight();
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let stopListening = (): void => {};
    /** 清理监听与宽限定时器 */
    const cleanup = (): void => {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      stopListening();
      signal.removeEventListener("abort", onAbort);
    };
    /** 完成类别核定 */
    const finish = (category: LyricEnhancementCategory): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(category);
    };
    /** 以取消错误结束等待 */
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(CANCELLED_ENHANCEMENT_ERROR));
    };
    /** 按当前权威状态重新评估类别 */
    const evaluate = (fromStateEvent: boolean): void => {
      if (settled) return;
      if (isCurrentPlaybackRequest(event, request)) {
        finish("player");
        return;
      }
      if (nowPlaying.isAuthoritativeLoadInFlight()) {
        sawLoading = true;
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        return;
      }
      if (sawLoading || fromStateEvent) finish("preview");
    };
    stopListening = nowPlaying.onAuthoritativeStateChange(() => evaluate(true));
    signal.addEventListener("abort", onAbort, { once: true });
    evaluate(false);
    if (!settled && !sawLoading) {
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (settled) return;
        if (isCurrentPlaybackRequest(event, request)) {
          finish("player");
        } else if (nowPlaying.isAuthoritativeLoadInFlight()) {
          sawLoading = true;
        } else {
          finish("preview");
        }
      }, AUTHORITATIVE_WAIT_GRACE_MS);
    }
  });
};

/**
 * 登记并执行歌词增强请求，请求类别仅由主进程按通道、发起方与当前播放状态核定
 * @param event - IPC 调用事件
 * @param request - 歌词增强请求
 * @param requestId - 必填的调用方请求标识
 * @param requested - 调用通道请求的类别
 * @returns 增强后的歌词及警告
 */
const handleEnhance = async (
  event: IpcMainInvokeEvent,
  request: LyricEnhancementRequest,
  requestId: unknown,
  requested: LyricEnhancementCategory,
) => {
  if (typeof requestId !== "string" || !requestId || requestId.length > 128) {
    throw new Error("歌词增强请求标识无效");
  }
  const id = requestId;
  const owner = event.sender.id;
  let deferredCategory = false;
  let category: LyricEnhancementCategory;
  if (requested === "player") {
    const immediate = resolvePlaybackCategoryImmediately(event, request);
    if (immediate) {
      category = immediate;
    } else {
      category = "player";
      deferredCategory = true;
    }
  } else if (requested === "preheat") {
    category = isMainWindowSender(event) ? "preheat" : "preview";
  } else {
    category = "preview";
  }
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
  const entry: ActiveRequest = { controller: new AbortController(), owner, category };
  activeRequests.set(id, entry);
  try {
    if (deferredCategory) {
      category = await waitForPlaybackCategory(event, request, entry.controller.signal);
      if (category !== entry.category) {
        let targetCount = 0;
        for (const active of activeRequests.values()) {
          if (active.category === category) targetCount += 1;
        }
        if (targetCount >= REQUEST_LIMITS[category]) {
          throw new Error("歌词增强请求过多，请稍后重试");
        }
        entry.category = category;
      }
    }
    if (entry.controller.signal.aborted) throw new Error(CANCELLED_ENHANCEMENT_ERROR);
    return await enhanceLyrics(request, entry.controller.signal, { category });
  } finally {
    if (activeRequests.get(id) === entry) {
      activeRequests.delete(id);
      releaseOwner(owner);
    }
  }
};

/** 注册歌词展示增强接口 */
export const registerLyricEnhancementIpc = (): void => {
  ipcMain.handle(
    "lyricEnhancement:enhance",
    (event, request: LyricEnhancementRequest, requestId: unknown) =>
      handleEnhance(event, request, requestId, "player"),
  );
  ipcMain.handle(
    "lyricEnhancement:preview",
    (event, request: LyricEnhancementRequest, requestId: unknown) =>
      handleEnhance(event, request, requestId, "preview"),
  );
  ipcMain.handle(
    "lyricEnhancement:preheat",
    (event, request: LyricEnhancementRequest, requestId: unknown) =>
      handleEnhance(event, request, requestId, "preheat"),
  );
  ipcMain.on("lyricEnhancement:cancel", (event, requestId: unknown) => {
    if (typeof requestId === "string" && requestId) {
      cancelOwnedRequest(requestId, event.sender.id);
    }
  });
  ipcMain.handle("lyricEnhancement:clearCache", clearLyricEnhancementCache);
};
