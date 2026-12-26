import { describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";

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

const MULTI_NAME_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="ja">
  <head>
    <metadata>
      <ttm:agent xml:id="v1" type="person">
        <ttm:name type="full">Mio</ttm:name>
        <ttm:name type="alias">Kei</ttm:name>
      </ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s">
      <p begin="0s" end="4s" ttm:agent="v1"><span begin="0s" end="1s">海</span></p>
    </div>
  </body>
</tt>`;

/** 同一行引用多个演唱者的 TTML */
const MULTI_AGENT_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="ja">
  <head>
    <metadata>
      <ttm:agent xml:id="v1" type="person"><ttm:name>Mio</ttm:name></ttm:agent>
      <ttm:agent xml:id="v2" type="person"><ttm:name>Kei</ttm:name></ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s">
      <p begin="0s" end="4s" ttm:agent="v1 v2"><span begin="0s" end="1s">海</span></p>
    </div>
  </body>
</tt>`;

/** 只有 v1000 合唱声部的 TTML */
const CHORUS_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xml:lang="ja">
  <head>
    <metadata>
      <ttm:agent xml:id="v1000" type="group"/>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s" itunes:songPart="Chorus">
      <p begin="0s" end="4s" ttm:agent="v1000"><span begin="0s" end="1s">海</span></p>
    </div>
  </body>
</tt>`;

/** v1000 之外还有具名 group 的 TTML */
const NAMED_GROUP_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="ja">
  <head>
    <metadata>
      <ttm:agent xml:id="v1000" type="group"/>
      <ttm:agent xml:id="v1001" type="group"><ttm:name>Choir</ttm:name></ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="8s">
      <p begin="0s" end="4s" ttm:agent="v1000"><span begin="0s" end="1s">海</span></p>
      <p begin="4s" end="8s" ttm:agent="v1001"><span begin="4s" end="5s">風</span></p>
    </div>
  </body>
</tt>`;

/** 根元素缺少 xmlns:amll 声明但使用了 amll:meta 的 TTML */
const MISSING_NAMESPACE_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xml:lang="en">
  <head>
    <metadata>
      <amll:meta key="musicName" value="Song"/>
      <ttm:agent xml:id="v1" type="person"><ttm:name>Mio</ttm:name></ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s" itunes:songPart="Verse 1">
      <p begin="0s" end="4s" ttm:agent="v1"><span begin="0s" end="1s">Hello</span></p>
    </div>
  </body>
</tt>`;

/** 多个本地化歌手别名且使用无名合唱声部的 TTML */
const LOCALIZED_ARTIST_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:amll="http://www.example.com/ns/amll" xml:lang="en">
  <head>
    <metadata>
      <amll:meta key="artists" value="Taylor Swift"/>
      <amll:meta key="artists" value="泰勒·斯威夫特"/>
      <ttm:agent xml:id="v1000" type="group"/>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s" itunes:songPart="Chorus">
      <p begin="0s" end="4s" ttm:agent="v1000"><span begin="0s" end="1s">Hello</span></p>
    </div>
  </body>
</tt>`;

/** 歌词行引用 Object 原型属性名的 TTML */
const PROTOTYPE_AGENT_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xml:lang="en">
  <head>
    <metadata>
      <ttm:agent xml:id="v1" type="person"><ttm:name>Mio</ttm:name></ttm:agent>
    </metadata>
  </head>
  <body>
    <div begin="0s" end="4s">
      <p begin="0s" end="4s" ttm:agent="toString"><span begin="0s" end="1s">Hello</span></p>
    </div>
  </body>
</tt>`;

/**
 * 创建只包含展示管线所需字段的曲目
 * @param artists - 歌手名称列表
 * @returns 测试用曲目
 */
const makeTrack = (artists: string[]): Track => ({
  id: "track",
  source: "local",
  title: "Song",
  duration: 8000,
  artists: artists.map((name) => ({ name })),
});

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

  it("组合同一演唱者的多个名称", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: MULTI_NAME_TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Mio & Kei"]);
  });

  it("组合同一行引用的多个演唱者", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: MULTI_AGENT_TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Mio & Kei"]);
  });

  it("只有 v1000 合唱时用全部歌手兜底", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: CHORUS_TTML },
      track: makeTrack(["Mio", "Kei"]),
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Mio & Kei"]);
  });

  it("存在其他 group 时不为无名合唱兜底", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: NAMED_GROUP_TTML },
      track: makeTrack(["Mio", "Kei"]),
    });

    expect(result.lines.map((line) => line.agentName)).toEqual([undefined, "Choir"]);
  });

  it("缺少 amll 命名空间声明时仍能解析歌词与标签", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: MISSING_NAMESPACE_TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Mio"]);
    expect(result.lines.map((line) => line.songPart)).toEqual(["Verse 1"]);
    expect(result.lines[0].words.map((word) => word.word).join("")).toBe("Hello");
  });

  it("未传入曲目时合唱只取首个歌手名称", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: LOCALIZED_ARTIST_TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual(["Taylor Swift"]);
  });

  it("忽略歌词行引用的原型属性名", () => {
    const result = parseLyricForDisplay({
      source: { source: "external", format: "ttml" },
      input: { content: PROTOTYPE_AGENT_TTML },
      track: null,
    });

    expect(result.lines.map((line) => line.agentName)).toEqual([undefined]);
  });
});
