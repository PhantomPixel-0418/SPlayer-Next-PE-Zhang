import { describe, expect, it } from "vitest";
import type { LyricDisplayLine } from "@shared/types/lyrics";

import { buildSongSections } from "./songSections";

const makeLine = (overrides: Partial<LyricDisplayLine> = {}): LyricDisplayLine => ({
  startTime: 0,
  endTime: 1000,
  words: [],
  translatedLyric: "",
  romanLyric: "",
  isBG: false,
  isDuet: false,
  ...overrides,
});

describe("播放条唱段标记", () => {
  it("在唱段变化处生成标记并补全演唱者", () => {
    const sections = buildSongSections([
      makeLine({ startTime: 0, songPart: "Verse 1", agentName: "A" }),
      makeLine({ startTime: 1000, songPart: "Verse 1" }),
      makeLine({ startTime: 8000, songPart: "Chorus" }),
      makeLine({ startTime: 12000, songPart: "Chorus", agentName: "B" }),
      makeLine({ startTime: 24000, songPart: "Bridge" }),
      makeLine({ startTime: 28000, songPart: "Chorus", agentName: "A" }),
    ]);

    expect(sections).toEqual([
      { time: 0, part: "Verse 1", agentName: "A" },
      { time: 8000, part: "Chorus", agentName: "B" },
      { time: 24000, part: "Bridge", agentName: undefined },
      { time: 28000, part: "Chorus", agentName: "A" },
    ]);
  });

  it("忽略无阶段行与背景行，首个唱段也生成边界", () => {
    const sections = buildSongSections([
      makeLine({ startTime: 0 }),
      makeLine({ startTime: 1000, songPart: "Verse 1", agentName: "A" }),
      makeLine({ startTime: 2000, songPart: "Chorus", agentName: "B", isBG: true }),
      makeLine({ startTime: 3000, songPart: "Verse 1", agentName: "A" }),
      makeLine({ startTime: 4000, songPart: "Chorus", agentName: "B" }),
    ]);

    expect(sections).toEqual([
      { time: 1000, part: "Verse 1", agentName: "A" },
      { time: 4000, part: "Chorus", agentName: "B" },
    ]);
  });

  it("无唱段行不把演唱者补到上一唱段", () => {
    const sections = buildSongSections([
      makeLine({ startTime: 0, songPart: "Verse 1" }),
      makeLine({ startTime: 1000, agentName: "A" }),
      makeLine({ startTime: 2000, songPart: "Verse 1", agentName: "B" }),
    ]);

    expect(sections).toEqual([{ time: 0, part: "Verse 1", agentName: "B" }]);
  });
});
