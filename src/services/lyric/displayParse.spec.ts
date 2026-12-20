import { describe, expect, it, vi } from "vitest";

vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    locale: "en",
    lyric: {
      detectBackgroundLyrics: true,
      autoGenerateWordByWord: false,
      enableExcludeLyrics: false,
      excludeLyricsUserKeywords: [],
      excludeLyricsUserRegexes: [],
    },
  }),
}));

import { parseLyricForDisplay } from "./displayParse";

const TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xml:lang="ja">
  <head>
    <metadata>
      <ttm:agent xml:id="v1" type="person"><ttm:name type="full">Mio</ttm:name></ttm:agent>
      <ttm:agent xml:id="v2" type="person">Kei</ttm:agent>
      <ttm:agent xml:id="v3" type="other"></ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="12s" itunes:songPart="Verse 1">
      <p begin="0s" end="4s" ttm:agent="v1"><span begin="0s" end="1s">海</span><span begin="1s" end="2s">風</span></p>
      <p begin="4s" end="8s" ttm:agent="v2"><span begin="4s" end="5s">朝</span><span begin="5s" end="6s">焼</span><span begin="6s" end="7s">け</span></p>
    </div>
    <div begin="12s" end="20s" itunes:songPart="Chorus">
      <p begin="12s" end="16s" ttm:agent="v3"><span begin="12s" end="13s">夜</span><span begin="13s" end="14s">明</span></p>
    </div>
  </body>
</tt>`;

describe("歌词展示解析", () => {
  it("读取嵌套与直接文本的演唱者名称", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Mio", "Kei", undefined]);
    expect(result.lines.map((line) => line.songPart)).toEqual(["Verse 1", "Verse 1", "Chorus"]);
  });
});
