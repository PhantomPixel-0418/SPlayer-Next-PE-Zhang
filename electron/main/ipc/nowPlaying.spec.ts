import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NowPlayingUpdatePayload } from "@shared/types/nowPlaying";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  on: vi.fn(),
  update: vi.fn(),
  setLyricOffset: vi.fn(),
  snapshot: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain: { handle: mocks.handle, on: mocks.on } }));
vi.mock("@main/utils/broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("@main/server/broadcast", () => ({ wsBroadcast: vi.fn() }));
vi.mock("@main/utils/logger", () => ({ ipcLog: { error: mocks.logError } }));
vi.mock("@main/services/nowPlaying", () => ({
  update: mocks.update,
  setLyricOffset: mocks.setLyricOffset,
  snapshot: mocks.snapshot,
  onTrackChange: vi.fn(),
  onLyricChange: vi.fn(),
  onPositionSync: vi.fn(),
  onLyricOffsetChange: vi.fn(),
  onLikeStateChangeEvent: vi.fn(),
}));

import { registerNowPlayingIpc } from "./nowPlaying";

const payload = {
  track: null,
  lyric: [],
  source: null,
} as unknown as NowPlayingUpdatePayload;

/** 注册并取得更新处理器 */
const getUpdateHandler = () => {
  registerNowPlayingIpc();
  return mocks.handle.mock.calls.find(([channel]) => channel === "nowPlaying:update")![1] as (
    event: never,
    payload: NowPlayingUpdatePayload,
  ) => boolean;
};

describe("播放状态更新 IPC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("接受有效更新并确认成功", () => {
    const handler = getUpdateHandler();
    expect(handler({} as never, payload)).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith(payload.track, payload.lyric, payload.source);
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.on.mock.calls.some(([channel]) => channel === "nowPlaying:update")).toBe(false);
  });

  it("无效歌词被拒绝时不抛错、记录日志并向发送方确认失败", () => {
    const error = new TypeError("歌词行结构无效");
    mocks.update.mockImplementationOnce(() => {
      throw error;
    });
    const handler = getUpdateHandler();
    let accepted: boolean | undefined;
    expect(() => {
      accepted = handler({} as never, payload);
    }).not.toThrow();
    expect(accepted).toBe(false);
    expect(mocks.logError).toHaveBeenCalledWith("拒绝无效歌词快照更新", error);
  });

  it("拒绝一次无效更新后仍继续处理后续有效更新", () => {
    mocks.update
      .mockImplementationOnce(() => {
        throw new TypeError("歌词行结构无效");
      })
      .mockImplementationOnce(() => undefined);
    const handler = getUpdateHandler();
    expect(handler({} as never, payload)).toBe(false);
    expect(handler({} as never, payload)).toBe(true);
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.logError).toHaveBeenCalledOnce();
  });
});
