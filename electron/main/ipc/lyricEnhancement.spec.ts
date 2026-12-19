import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LyricEnhancementRequest,
  LyricEnhancementResult,
} from "@shared/types/lyricEnhancement";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  enhanceLyrics: vi.fn(),
  clearCache: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain: { handle: mocks.handle, on: mocks.on } }));
vi.mock("@main/services/lyricEnhancement", () => ({
  enhanceLyrics: mocks.enhanceLyrics,
  clearLyricEnhancementCache: mocks.clearCache,
}));

import { registerLyricEnhancementIpc } from "./lyricEnhancement";

const request: LyricEnhancementRequest = {
  versionKey: "v1",
  locale: "zh-CN",
  lines: [],
  translate: false,
  pronunciation: false,
  pronunciationGranularity: "line",
  ruby: false,
};
const result: LyricEnhancementResult = { lines: [], warnings: [] };

/** 构造带 WebContents 标识的 IPC 事件 */
const event = (owner: number) => ({ sender: { id: owner } }) as never;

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
  const cancel = mocks.on.mock.calls.find(
    ([channel]) => channel === "lyricEnhancement:cancel",
  )![1] as (ipcEvent: never, requestId: unknown) => void;
  return { enhance, preview, cancel };
};

describe("歌词增强 IPC 请求所有权", () => {
  beforeEach(() => {
    mocks.handle.mockClear();
    mocks.on.mockClear();
    mocks.enhanceLyrics.mockReset();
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
    const pending = Array.from({ length: 64 }, (_, index) =>
      enhance(event(1), request, `limit-${index}`),
    );
    expect(signals).toHaveLength(64);
    await expect(enhance(event(1), request, "limit-64")).rejects.toThrow("请求过多");
    expect(signals[0]?.aborted).toBe(false);
    releases.forEach((release) => release());
    await expect(Promise.all(pending)).resolves.toHaveLength(64);
    mocks.enhanceLyrics.mockResolvedValueOnce(result);
    await expect(enhance(event(1), request, "limit-65")).resolves.toEqual(result);
  });

  it("预览类别由主进程通道决定而不读取请求载荷", async () => {
    mocks.enhanceLyrics.mockResolvedValue(result);
    const { enhance, preview } = getHandlers();
    await enhance(
      event(1),
      { ...request, preview: true } as LyricEnhancementRequest,
      "normal-request",
    );
    await preview(event(1), request, "preview-request");
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ versionKey: "v1" }),
      expect.any(AbortSignal),
      { preview: false },
    );
    expect(mocks.enhanceLyrics).toHaveBeenNthCalledWith(2, request, expect.any(AbortSignal), {
      preview: true,
    });
  });
});
