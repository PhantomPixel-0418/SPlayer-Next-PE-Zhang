import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LyricEnhancementRequest,
  LyricEnhancementResult,
} from "@shared/types/lyricEnhancement";
import { buildLyricVersionKey } from "@shared/utils/lyricEnhancement";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  enhanceLyrics: vi.fn(),
  clearCache: vi.fn(),
  snapshot: vi.fn(),
  getAuthoritativeTrack: vi.fn(),
  isAuthoritativeLoadInFlight: vi.fn(),
  onAuthoritativeStateChange: vi.fn(),
  getMainWindow: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain: { handle: mocks.handle, on: mocks.on } }));
vi.mock("@main/services/lyricEnhancement", () => ({
  enhanceLyrics: mocks.enhanceLyrics,
  clearLyricEnhancementCache: mocks.clearCache,
}));
vi.mock("@main/services/nowPlaying", () => ({
  snapshot: mocks.snapshot,
  getAuthoritativeTrack: mocks.getAuthoritativeTrack,
  isAuthoritativeLoadInFlight: mocks.isAuthoritativeLoadInFlight,
  onAuthoritativeStateChange: mocks.onAuthoritativeStateChange,
}));
vi.mock("@main/window", () => ({ getMainWindow: mocks.getMainWindow }));

import { registerLyricEnhancementIpc } from "./lyricEnhancement";

const currentTrack = {
  source: "netease",
  id: "track-1",
  serverId: "1",
  serverRevision: undefined,
} as never;
const currentSource = { source: "online", platform: "netease", format: "lrc" } as never;
const currentLine = {
  startTime: 0,
  endTime: 1000,
  words: [{ word: "原文", startTime: 0, endTime: 1000 }],
} as never;
const request: LyricEnhancementRequest = {
  versionKey: buildLyricVersionKey(currentTrack, currentSource),
  locale: "zh-CN",
  lines: [currentLine],
  translate: false,
  pronunciation: false,
  pronunciationGranularity: "line",
  ruby: false,
};
const result: LyricEnhancementResult = { lines: [], warnings: [] };

/** 构造可触发销毁事件的 WebContents 替身 */
const makeSender = (owner: number) => ({
  id: owner,
  once: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  isDestroyed: vi.fn(() => false),
});

let mainSender = makeSender(1);

/** 构造带 WebContents 标识的 IPC 事件 */
const event = (owner: number) =>
  ({ sender: owner === 1 ? mainSender : makeSender(owner) }) as never;

/** 注册并取得增强、预览与取消处理器 */
const getHandlers = () => {
  registerLyricEnhancementIpc();
  const findHandle = (channel: string) =>
    mocks.handle.mock.calls.find(([name]) => name === channel)![1] as (
      ipcEvent: never,
      request: LyricEnhancementRequest,
      requestId?: string,
    ) => Promise<LyricEnhancementResult>;
  const enhance = findHandle("lyricEnhancement:enhance");
  const preview = findHandle("lyricEnhancement:preview");
  const preheat = findHandle("lyricEnhancement:preheat");
  const cancel = mocks.on.mock.calls.find(
    ([channel]) => channel === "lyricEnhancement:cancel",
  )![1] as (ipcEvent: never, requestId: unknown) => void;
  return { enhance, preview, preheat, cancel };
};

describe("歌词增强 IPC 请求所有权", () => {
  beforeEach(() => {
    mocks.handle.mockClear();
    mocks.on.mockClear();
    mocks.enhanceLyrics.mockReset();
    mocks.snapshot.mockReset();
    mocks.snapshot.mockReturnValue({
      track: currentTrack,
      source: currentSource,
      lyric: [currentLine],
    });
    mocks.getAuthoritativeTrack.mockReset();
    mocks.getAuthoritativeTrack.mockReturnValue(currentTrack);
    mocks.isAuthoritativeLoadInFlight.mockReset();
    mocks.isAuthoritativeLoadInFlight.mockReturnValue(false);
    mocks.onAuthoritativeStateChange.mockReset();
    mocks.onAuthoritativeStateChange.mockReturnValue(() => {});
    mainSender = makeSender(1);
    mocks.getMainWindow.mockReset();
    mocks.getMainWindow.mockReturnValue({ webContents: mainSender });
  });

  it("仅请求所有者可以取消在途增强请求", async () => {
    let signal: AbortSignal | undefined;
    mocks.enhanceLyrics.mockImplementationOnce((_request, nextSignal: AbortSignal) => {
      signal = nextSignal;
      return new Promise((_resolve, reject) => {
        nextSignal.addEventListener("abort", () => reject(new Error("已取消")), { once: true });
      });
    });
    const { enhance, cancel } = getHandlers();
    const pending = enhance(event(1), request, "owned-request");
    cancel(event(2), "owned-request");
    expect(signal?.aborted).toBe(false);
    cancel(event(1), "owned-request");
    expect(signal?.aborted).toBe(true);
    await expect(pending).rejects.toThrow("已取消");
  });

  it("不同所有者不能替换同标识的在途请求", async () => {
    let signal: AbortSignal | undefined;
    mocks.enhanceLyrics.mockImplementationOnce((_request, nextSignal: AbortSignal) => {
      signal = nextSignal;
      return new Promise((_resolve, reject) => {
        nextSignal.addEventListener("abort", () => reject(new Error("已取消")), { once: true });
      });
    });
    const { enhance, cancel } = getHandlers();
    const first = enhance(event(1), request, "shared-request");
    await expect(enhance(event(2), request, "shared-request")).rejects.toThrow("请求标识冲突");
    expect(signal?.aborted).toBe(false);
    cancel(event(1), "shared-request");
    await expect(first).rejects.toThrow("已取消");
  });

  it("在途请求达到上限时拒绝新登记且不取消已有请求", async () => {
    const signals: AbortSignal[] = [];
    const releases: Array<() => void> = [];
    mocks.enhanceLyrics.mockImplementation((_request, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((resolve) => {
        releases.push(() => resolve(result));
      });
    });
    const { enhance } = getHandlers();
    const pending = Array.from({ length: 32 }, (_, index) =>
      enhance(event(1), request, `limit-${index}`),
    );
    expect(signals).toHaveLength(32);
    await expect(enhance(event(1), request, "limit-32")).rejects.toThrow("请求过多");
    expect(signals[0]?.aborted).toBe(false);
    releases.forEach((release) => release());
    await expect(Promise.all(pending)).resolves.toHaveLength(32);
    mocks.enhanceLyrics.mockResolvedValueOnce(result);
    await expect(enhance(event(1), request, "limit-33")).resolves.toEqual(result);
  });

  it("预览登记占满预览配额后不影响播放器请求登记", async () => {
    const releases: Array<() => void> = [];
    mocks.enhanceLyrics.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve(result));
        }),
    );
    const { enhance, preview } = getHandlers();
    const pending = Array.from({ length: 32 }, (_, index) =>
      preview(event(1), request, `preview-limit-${index}`),
    );
    await expect(preview(event(1), request, "preview-limit-32")).rejects.toThrow("请求过多");
    mocks.enhanceLyrics.mockResolvedValueOnce(result);
    await expect(enhance(event(1), request, "player-1")).resolves.toEqual(result);
    releases.forEach((release) => release());
    await expect(Promise.all(pending)).resolves.toHaveLength(32);
  });

  it("播放器类别只接受主窗口当前歌词正文的请求", async () => {
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { enhance } = getHandlers();
    await enhance(event(2), request, "other-window");
    await enhance(
      event(1),
      {
        ...request,
        lines: [
          {
            startTime: 0,
            endTime: 1000,
            words: [{ word: "伪造", startTime: 0, endTime: 1000 }],
          },
        ] as never,
      },
      "mismatched-body",
    );
    await enhance(
      event(1),
      {
        ...request,
        lines: [{ startTime: 0, endTime: 2000, words: [] }] as never,
      },
      "mismatched-timeline",
    );
    await enhance(event(1), request, "main-window");
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ versionKey: request.versionKey }),
      expect.any(AbortSignal),
      { category: "preview" },
    );
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ versionKey: request.versionKey }),
      expect.any(AbortSignal),
      { category: "preview" },
    );
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ versionKey: request.versionKey }),
      expect.any(AbortSignal),
      { category: "preview" },
    );
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(4, request, expect.any(AbortSignal), {
      category: "player",
    });
  });

  it("发起方销毁时取消其名下请求且不影响其他窗口", async () => {
    const signals = new Map<string, AbortSignal>();
    mocks.enhanceLyrics.mockImplementation((req, signal: AbortSignal) => {
      signals.set(req.versionKey, signal);
      return new Promise(() => {});
    });
    const otherSender = makeSender(2);
    const { enhance, cancel } = getHandlers();
    void enhance(event(1), request, "main-owner");
    const otherRequest = {
      ...request,
      versionKey: buildLyricVersionKey({ id: "track-2" } as never, currentSource),
    };
    void enhance({ sender: otherSender } as never, otherRequest, "other-owner");
    const mainSignal = signals.get(request.versionKey)!;
    const otherSignal = signals.get(otherRequest.versionKey)!;
    const destroyedCall = mainSender.once.mock.calls.find(
      (call: unknown[]) => call[0] === "destroyed",
    );
    const destroyed = destroyedCall?.[1] as (() => void) | undefined;
    expect(destroyed).toBeTypeOf("function");
    destroyed?.();
    expect(mainSignal.aborted).toBe(true);
    expect(otherSignal.aborted).toBe(false);
    cancel({ sender: otherSender } as never, "other-owner");
  });

  it("所有通道强制要求有效请求标识并在启动前报错", async () => {
    const { enhance, preview, preheat } = getHandlers();
    await expect(enhance(event(1), request as never)).rejects.toThrow("标识无效");
    await expect(preview(event(1), request as never)).rejects.toThrow("标识无效");
    await expect(preheat(event(1), request as never)).rejects.toThrow("标识无效");
    await expect(enhance(event(1), request, "")).rejects.toThrow("标识无效");
    await expect(preview(event(1), request, "x".repeat(129))).rejects.toThrow("标识无效");
    expect(mocks.enhanceLyrics).not.toHaveBeenCalled();
  });

  it("预览类别由主进程按通道与当前播放版本核定", async () => {
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { enhance, preview } = getHandlers();
    await enhance(
      event(1),
      { ...request, preview: true } as LyricEnhancementRequest,
      "normal-request",
    );
    await preview(event(1), request, "preview-request");
    await enhance(event(1), { ...request, versionKey: "stale" }, "stale-request");
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ versionKey: request.versionKey }),
      expect.any(AbortSignal),
      { category: "player" },
    );
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(2, request, expect.any(AbortSignal), {
      category: "preview",
    });
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ versionKey: "stale" }),
      expect.any(AbortSignal),
      { category: "preview" },
    );
  });

  it("没有当前播放歌词时普通通道请求也按预览配额处理", async () => {
    mocks.enhanceLyrics.mockResolvedValue(result);
    mocks.snapshot.mockReturnValue({ track: null, source: null });
    const { enhance } = getHandlers();
    await enhance(event(1), request, "no-playback-request");
    expect(mocks.enhanceLyrics).toHaveBeenCalledWith(request, expect.any(AbortSignal), {
      category: "preview",
    });
  });

  it("展示曲目与主进程实际加载曲目不一致时加载结束后按预览处理", async () => {
    const listeners = new Set<() => void>();
    let loading = false;
    mocks.getAuthoritativeTrack.mockReturnValue({
      ...(currentTrack as Record<string, unknown>),
      id: "other",
    });
    mocks.isAuthoritativeLoadInFlight.mockImplementation(() => loading);
    mocks.onAuthoritativeStateChange.mockImplementation((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { enhance } = getHandlers();
    const pending = enhance(event(1), request, "mismatched-loaded-track");
    loading = true;
    listeners.forEach((listener) => listener());
    loading = false;
    listeners.forEach((listener) => listener());
    await expect(pending).resolves.toEqual(result);
    expect(mocks.enhanceLyrics).toHaveBeenCalledWith(request, expect.any(AbortSignal), {
      category: "preview",
    });
  });

  it("歌词先于原生加载提交时等待权威曲目更新并按播放器类别执行", async () => {
    const listeners = new Set<() => void>();
    let loading = false;
    let loaded = { ...(currentTrack as Record<string, unknown>), id: "old" };
    mocks.getAuthoritativeTrack.mockImplementation(() => loaded);
    mocks.isAuthoritativeLoadInFlight.mockImplementation(() => loading);
    mocks.onAuthoritativeStateChange.mockImplementation((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { enhance } = getHandlers();
    const pending = enhance(event(1), request, "deferred-player");
    expect(mocks.enhanceLyrics).not.toHaveBeenCalled();
    loading = true;
    listeners.forEach((listener) => listener());
    loaded = currentTrack;
    listeners.forEach((listener) => listener());
    await expect(pending).resolves.toEqual(result);
    expect(mocks.enhanceLyrics).toHaveBeenCalledWith(request, expect.any(AbortSignal), {
      category: "player",
    });
    expect(listeners.size).toBe(0);
  });

  it("等待权威加载失败并降为预览时仍受预览配额限制", async () => {
    const listeners = new Set<() => void>();
    let loading = false;
    const releases: Array<() => void> = [];
    mocks.getAuthoritativeTrack.mockReturnValue({
      ...(currentTrack as Record<string, unknown>),
      id: "old",
    });
    mocks.isAuthoritativeLoadInFlight.mockImplementation(() => loading);
    mocks.onAuthoritativeStateChange.mockImplementation((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    mocks.enhanceLyrics.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve(result));
        }),
    );
    const { enhance, preview } = getHandlers();
    const previews = Array.from({ length: 32 }, (_, index) =>
      preview(event(1), request, `preview-full-${index}`),
    );
    const pending = enhance(event(1), request, "downgrade-preview");
    const assertion = expect(pending).rejects.toThrow("请求过多");
    loading = true;
    listeners.forEach((listener) => listener());
    loading = false;
    listeners.forEach((listener) => listener());
    await assertion;
    expect(mocks.enhanceLyrics).toHaveBeenCalledTimes(32);
    releases.forEach((release) => release());
    await expect(Promise.all(previews)).resolves.toHaveLength(32);
  });

  it("没有原生加载启动时宽限期结束后按预览处理", async () => {
    vi.useFakeTimers();
    try {
      mocks.getAuthoritativeTrack.mockReturnValue({
        ...(currentTrack as Record<string, unknown>),
        id: "old",
      });
      mocks.enhanceLyrics.mockResolvedValue(result);
      const { enhance } = getHandlers();
      const pending = enhance(event(1), request, "grace-preview");
      const assertion = expect(pending).resolves.toEqual(result);
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
      expect(mocks.enhanceLyrics).toHaveBeenCalledWith(request, expect.any(AbortSignal), {
        category: "preview",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("预热通道使用独立类别且要求请求标识，其他窗口降级为预览", async () => {
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { preheat } = getHandlers();
    await expect(preheat(event(1), request)).rejects.toThrow("标识无效");
    await preheat(event(1), request, "preheat-1");
    await preheat(event(2), request, "preheat-2");
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(1, request, expect.any(AbortSignal), {
      category: "preheat",
    });
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(2, request, expect.any(AbortSignal), {
      category: "preview",
    });
  });

  it("发起方崩溃或重载导航时取消其名下请求", async () => {
    const signals: AbortSignal[] = [];
    mocks.enhanceLyrics.mockImplementation((_request, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    const { enhance } = getHandlers();
    void enhance(event(1), request, "crash-request");
    const renderGone = mainSender.on.mock.calls.find(
      (call: unknown[]) => call[0] === "render-process-gone",
    )?.[1] as (() => void) | undefined;
    expect(renderGone).toBeTypeOf("function");
    renderGone?.();
    expect(signals[0]?.aborted).toBe(true);
  });

  it("主框架重载导航时取消发起方请求，子框架导航不取消", async () => {
    const signals: AbortSignal[] = [];
    mocks.enhanceLyrics.mockImplementation((_request, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    const { enhance } = getHandlers();
    void enhance(event(1), request, "reload-request");
    const navigate = mainSender.on.mock.calls.find(
      (call: unknown[]) => call[0] === "did-start-navigation",
    )?.[1] as ((...args: unknown[]) => void) | undefined;
    expect(navigate).toBeTypeOf("function");
    navigate?.({}, "https://example.test/sub", true, true);
    expect(signals[0]?.aborted).toBe(false);
    navigate?.({}, "https://example.test/", false, true);
    expect(signals[0]?.aborted).toBe(true);
  });
});
