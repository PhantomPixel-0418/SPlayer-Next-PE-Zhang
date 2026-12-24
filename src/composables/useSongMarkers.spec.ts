import { reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricDisplayLine } from "@shared/types/lyrics";
import { useSongMarkers } from "./useSongMarkers";

const status = reactive({ duration: 0, lyricOffsetMs: 0 });
const media = reactive<{ parsedLyric: LyricDisplayLine[] }>({ parsedLyric: [] });
const settings = reactive({ preset: { hideSongSectionMarkers: false } });

vi.mock("@/stores/status", () => ({ useStatusStore: () => status }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => media }));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => settings }));

const makeLine = (startTime: number, songPart: string, agentName?: string): LyricDisplayLine => ({
  startTime,
  endTime: startTime + 1000,
  words: [],
  translatedLyric: "",
  romanLyric: "",
  isBG: false,
  isDuet: false,
  songPart,
  agentName,
});

describe("播放条唱段刻度", () => {
  beforeEach(() => {
    status.duration = 10000;
    status.lyricOffsetMs = 0;
    settings.preset.hideSongSectionMarkers = false;
    media.parsedLyric = [makeLine(1000, "Verse 1", "A"), makeLine(5000, "Chorus", "B")];
  });

  it("按歌词偏移量换算唱段刻度时间", () => {
    const markers = useSongMarkers();
    expect(markers.value).toEqual([
      { value: 1000, label: "Verse 1", description: "A" },
      { value: 5000, label: "Chorus", description: "B" },
    ]);

    status.lyricOffsetMs = 250;
    expect(markers.value.map((marker) => marker.value)).toEqual([750, 4750]);
  });

  it("隐藏开关开启或时长为零时不生成刻度", () => {
    const markers = useSongMarkers();
    settings.preset.hideSongSectionMarkers = true;
    expect(markers.value).toEqual([]);

    settings.preset.hideSongSectionMarkers = false;
    status.duration = 0;
    expect(markers.value).toEqual([]);
  });
});
