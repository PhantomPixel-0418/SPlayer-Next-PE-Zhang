import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricData } from "@shared/types/lyrics";
import type { Track } from "@shared/types/player";

vi.mock("@main/store", () => ({ store: { get: () => ({}), set: vi.fn() } }));

describe("交接后的歌词窗口锚点", () => {
  beforeEach(() => vi.resetModules());

  it("等新曲歌词到达再采用引擎锚点，后续歌词更新不覆盖新进度", async () => {
    const service = await import("./nowPlaying");
    service.update({ id: "old" } as Track, [], null);
    service.prepareTransition("next", {
      position: 2400,
      state: "playing",
      speed: 1.5,
      timestamp: 12345,
    });
    expect(service.snapshot().track?.id).toBe("old");
    service.update({ id: "next" } as Track, [], null);
    expect(service.snapshot()).toMatchObject({
      position: 2400,
      speed: 1.5,
      sendTimestamp: 12345,
      playing: true,
    });
    service.onPosition(3000, true);
    service.update({ id: "next" } as Track, [], null);
    expect(service.snapshot().position).toBe(3000);
  });

  it("暂停的交接不会把歌词窗口恢复为播放态", async () => {
    const service = await import("./nowPlaying");
    service.prepareTransition("next", {
      position: 1700,
      state: "paused",
      speed: 1,
      timestamp: 12345,
    });
    service.update({ id: "next" } as Track, [], null);
    expect(service.snapshot()).toMatchObject({ position: 1700, playing: false, state: "paused" });
  });

  it("同步喜欢状态并在清空曲目时复位", async () => {
    const service = await import("./nowPlaying");
    const listener = vi.fn();
    const off = service.onLikeStateChangeEvent(listener);

    service.update({ id: "track-1" } as Track, [], null);
    service.onLikeStateChange(true);
    expect(service.lightSnapshot().liked).toBe(true);
    expect(listener).toHaveBeenLastCalledWith({ liked: true });

    service.clear();
    expect(service.lightSnapshot().liked).toBe(false);
    expect(listener).toHaveBeenLastCalledWith({ liked: false });
    off();
  });

  it("权威曲目或加载状态变化时通知等待方", async () => {
    const service = await import("./nowPlaying");
    const listener = vi.fn();
    const off = service.onAuthoritativeStateChange(listener);

    expect(service.isAuthoritativeLoadInFlight()).toBe(false);
    service.beginAuthoritativeLoad();
    expect(service.isAuthoritativeLoadInFlight()).toBe(true);
    service.setAuthoritativeTrack({ id: "next" } as Track);
    expect(service.getAuthoritativeTrack()?.id).toBe("next");
    service.finishAuthoritativeLoad();
    expect(service.isAuthoritativeLoadInFlight()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(3);
    off();
    service.setAuthoritativeTrack(null);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("歌词偏移事件携带保存时使用的歌词源", async () => {
    const service = await import("./nowPlaying");
    const listener = vi.fn();
    const off = service.onLyricOffsetChange(listener);
    const source: NonNullable<LyricData> = { source: "online", format: "lrc", platform: "netease" };

    service.update({ id: "track-source" } as Track, [], source);
    expect(listener).toHaveBeenLastCalledWith({
      trackId: "track-source",
      source,
      offsetMs: 0,
    });

    service.setLyricOffset("track-source", 150);
    expect(listener).toHaveBeenLastCalledWith({
      trackId: "track-source",
      source,
      offsetMs: 150,
    });
    off();
  });
});
