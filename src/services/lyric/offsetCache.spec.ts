import { beforeEach, describe, expect, it } from "vitest";
import type { LyricData } from "@shared/types/lyrics";
import {
  getLyricOffset,
  isSameLyricOffsetSource,
  lyricOffsetSourceKey,
  rememberLyricOffset,
} from "./offsetCache";

const source = { source: "online", format: "lrc", platform: "netease" } as NonNullable<LyricData>;

describe("lyric offsetCache", () => {
  beforeEach(() => {
    // 覆盖旧缓存键，避免不同用例之间互相影响
    for (let i = 0; i < 205; i++) {
      rememberLyricOffset(`reset-${i}`, source, i);
    }
  });

  it("平台在线歌词与手动 TTML 歌词的偏移来源彼此隔离", () => {
    const ttml = { source: "online", format: "ttml" } as NonNullable<LyricData>;
    expect(lyricOffsetSourceKey(source)).toBe("online:netease");
    expect(lyricOffsetSourceKey(ttml)).toBe("online");
    expect(
      isSameLyricOffsetSource(source, {
        source: "online",
        format: "lrc",
        platform: "netease",
      } as NonNullable<LyricData>),
    ).toBe(true);
    expect(isSameLyricOffsetSource(source, ttml)).toBe(false);
  });

  it("未命中缓存时回退持久化配置", () => {
    expect(getLyricOffset("missing-track", source, { "missing-track|online:netease": 120 })).toBe(
      120,
    );
    expect(getLyricOffset("missing-track", source, {})).toBe(0);
  });

  it("容量超限时淘汰最旧条目", () => {
    for (let i = 0; i < 205; i++) {
      rememberLyricOffset(`track-${i}`, source, i);
    }
    expect(getLyricOffset("track-0", source, {})).toBe(0);
    expect(getLyricOffset("track-4", source, {})).toBe(0);
    expect(getLyricOffset("track-5", source, {})).toBe(5);
    expect(getLyricOffset("track-204", source, {})).toBe(204);
  });

  it("重新写入会把条目移到最新位置", () => {
    for (let i = 0; i < 200; i++) {
      rememberLyricOffset(`fresh-${i}`, source, i);
    }
    rememberLyricOffset("fresh-0", source, 999);
    rememberLyricOffset("fresh-extra", source, 1);
    expect(getLyricOffset("fresh-0", source, {})).toBe(999);
    expect(getLyricOffset("fresh-1", source, {})).toBe(0);
  });
});
