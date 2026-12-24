import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricLine } from "lyric-kit";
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

  it("对外歌词快照只保留公开字段", async () => {
    const service = await import("./nowPlaying");
    const listener = vi.fn();
    const off = service.onLyricChange(listener);
    const line = {
      id: "line-1",
      language: "ja",
      words: [
        {
          word: "海",
          startTime: 0,
          endTime: 500,
          romanWord: "umi",
          obscene: false,
          emptyBeat: 2,
          ruby: [{ word: "うみ", startTime: 0, endTime: 500, extraRuby: "drop" }],
          extraWord: "drop",
        },
      ],
      translatedLyric: "Sea",
      romanLyric: "umi",
      startTime: 0,
      endTime: 1000,
      isBG: false,
      isDuet: true,
      agentId: "v1",
      songPart: "Verse 1",
      blockIndex: 2,
      agentName: "Mio",
      agentLabel: "Mio · Verse 1",
      extraLine: "drop",
    } as unknown as LyricLine;

    service.update({ id: "track-lyric" } as Track, [line], null);

    const lyric = service.lyricSnapshot().lyric as unknown as Array<Record<string, unknown>>;
    expect(lyric).toHaveLength(1);
    expect(lyric[0]).not.toHaveProperty("agentName");
    expect(lyric[0]).not.toHaveProperty("agentLabel");
    expect(lyric[0]).not.toHaveProperty("extraLine");
    expect(lyric[0]).toMatchObject({
      id: "line-1",
      language: "ja",
      translatedLyric: "Sea",
      romanLyric: "umi",
      agentId: "v1",
      songPart: "Verse 1",
      blockIndex: 2,
      isDuet: true,
    });

    const words = lyric[0].words as Array<Record<string, unknown>>;
    expect(words[0]).not.toHaveProperty("extraWord");
    expect(words[0]).toMatchObject({
      word: "海",
      romanWord: "umi",
      obscene: false,
      emptyBeat: 2,
    });
    expect(words[0].ruby).toEqual([{ word: "うみ", startTime: 0, endTime: 500 }]);

    expect(service.snapshot().lyric).toEqual(lyric);
    const payload = listener.mock.calls.at(-1)?.[0] as {
      lyric?: Array<Record<string, unknown>>;
    };
    expect(payload.lyric?.[0]).not.toHaveProperty("agentName");
    expect(payload.lyric?.[0]).not.toHaveProperty("agentLabel");
    off();
  });

  it("歌词快照转换失败时保留上一份完整状态且不广播", async () => {
    const service = await import("./nowPlaying");
    const trackListener = vi.fn();
    const lyricListener = vi.fn();
    const offTrack = service.onTrackChange(trackListener);
    const offLyric = service.onLyricChange(lyricListener);
    const previousTrack = { id: "stable" } as Track;
    const previousSource: NonNullable<LyricData> = {
      source: "online",
      format: "ttml",
      platform: "netease",
    };
    service.update(previousTrack, [], previousSource);
    trackListener.mockClear();
    lyricListener.mockClear();

    const brokenLine = { words: null } as unknown as LyricLine;
    expect(() => service.update({ id: "next" } as Track, [brokenLine], null)).toThrow(TypeError);
    const snapshot = service.snapshot();
    expect(snapshot.track).toBe(previousTrack);
    expect(snapshot.lyric).toEqual([]);
    expect(snapshot.source).toBe(previousSource);
    expect(trackListener).not.toHaveBeenCalled();
    expect(lyricListener).not.toHaveBeenCalled();
    offTrack();
    offLyric();
  });
});
