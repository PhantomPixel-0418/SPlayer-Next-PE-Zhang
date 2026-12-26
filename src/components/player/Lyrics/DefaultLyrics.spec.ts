import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricLine } from "lyric-kit";

import { nextTick } from "vue";
import { useSettingsStore } from "@/stores/settings";
import DefaultLyrics from "./DefaultLyrics.vue";
import Lyrics from "./index.vue";

vi.mock("@/stores/settings", async () => {
  const { reactive } = await import("vue");
  const settings = reactive({
    lyric: {
      engine: "physics",
      alignment: "auto",
      springMass: 0.9,
      springDamping: 15,
      springStiffness: 90,
    },
    preset: {
      hideLyricAgentLabels: false,
      hideSongSectionMarkers: false,
    },
  });
  return { useSettingsStore: () => settings };
});

const lyricGlobals = {
  stubs: { AMLLLyrics: true, LyricCredit: true },
};

const makeLine = (word: string): LyricLine => ({
  startTime: 1000,
  endTime: 2000,
  words: [{ word, startTime: 1000, endTime: 2000 }],
  translatedLyric: "译文",
  romanLyric: "",
  isBG: false,
  isDuet: false,
});

describe("默认歌词引擎配置同步", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    useSettingsStore().lyric.alignment = "auto";
  });

  afterEach(() => vi.unstubAllGlobals());

  it("应用歌词设置直接驱动默认引擎的水平对齐", async () => {
    const settings = useSettingsStore();
    const wrapper = mount(Lyrics, {
      props: { lyricLines: [makeLine("正文")] },
      global: lyricGlobals,
    });
    try {
      await flushPromises();
      const root = wrapper.get(".lp-root");
      expect(root.classes().filter((value) => value.startsWith("lp-align-"))).toEqual([]);
      settings.lyric.alignment = "center";
      await nextTick();
      expect(root.classes()).toContain("lp-align-center");
      settings.lyric.alignment = "right";
      await nextTick();
      expect(root.classes()).toContain("lp-align-right");
    } finally {
      wrapper.unmount();
    }
  });

  it("初始化和动态切换水平对齐保留原歌词 DOM，auto 恢复声部布局", async () => {
    const wrapper = mount(DefaultLyrics, {
      props: { lyricLines: [makeLine("正文")], alignment: "center" },
      global: lyricGlobals,
    });
    try {
      const original = wrapper.get(".lp-line").element;
      expect(wrapper.classes()).toContain("lp-align-center");
      for (const alignment of ["right", "left", "auto"] as const) {
        await wrapper.setProps({ alignment });
        expect(wrapper.get(".lp-line").element).toBe(original);
        const classes = wrapper.classes().filter((value) => value.startsWith("lp-align-"));
        expect(classes).toEqual(alignment === "auto" ? [] : [`lp-align-${alignment}`]);
      }
    } finally {
      wrapper.unmount();
    }
  });

  it("冻结时缓冲歌词更换，恢复后使用最新歌词和对齐配置", async () => {
    const wrapper = mount(DefaultLyrics, {
      props: { lyricLines: [makeLine("旧歌词")] },
      global: lyricGlobals,
    });
    try {
      wrapper.vm.freeze();
      await wrapper.setProps({ lyricLines: [makeLine("新歌词")], alignment: "right" });
      expect(wrapper.get(".lp-main").text()).toBe("旧歌词");
      wrapper.vm.resume();
      expect(wrapper.get(".lp-main").text()).toBe("新歌词");
      expect(wrapper.classes()).toContain("lp-align-right");
    } finally {
      wrapper.unmount();
    }
  });

  it("在演唱者与唱段变化时插入组合标签并按声部对齐", () => {
    const wrapper = mount(DefaultLyrics, {
      props: {
        lyricLines: [
          { ...makeLine("海風"), agentId: "v1", agentName: "Mio", songPart: "Verse 1" },
          {
            ...makeLine("朝焼け"),
            agentId: "v2",
            agentName: "Kei",
            songPart: "Verse 1",
            isDuet: true,
          },
        ],
      },
      global: lyricGlobals,
    });
    try {
      const labels = wrapper.findAll(".lp-agent-label");
      expect(labels.map((label) => label.text())).toEqual(["Mio · Verse 1", "Verse 1 · Kei"]);
      expect(labels.every((label) => label.classes("lp-sub"))).toBe(true);
      expect(labels[0].attributes("data-duet")).toBe("false");
      expect(labels[1].attributes("data-duet")).toBe("true");
      expect((labels[0].element as HTMLElement).style.textAlign).toBe("left");
      expect((labels[1].element as HTMLElement).style.textAlign).toBe("right");
    } finally {
      wrapper.unmount();
    }
  });

  it("切换水平对齐时同步更新行标签对齐", async () => {
    const wrapper = mount(DefaultLyrics, {
      props: {
        lyricLines: [{ ...makeLine("海風"), agentId: "v1", agentName: "Mio", songPart: "Verse 1" }],
        alignment: "auto",
      },
      global: lyricGlobals,
    });
    try {
      expect((wrapper.get(".lp-agent-label").element as HTMLElement).style.textAlign).toBe("left");

      await wrapper.setProps({ alignment: "center" });
      expect((wrapper.get(".lp-agent-label").element as HTMLElement).style.textAlign).toBe(
        "center",
      );

      await wrapper.setProps({ alignment: "right" });
      expect((wrapper.get(".lp-agent-label").element as HTMLElement).style.textAlign).toBe("right");

      await wrapper.setProps({ alignment: "auto" });
      expect((wrapper.get(".lp-agent-label").element as HTMLElement).style.textAlign).toBe("left");
    } finally {
      wrapper.unmount();
    }
  });

  it("关闭歌词标签设置后移除行标签，重新开启后恢复", async () => {
    const settings = useSettingsStore();
    const wrapper = mount(Lyrics, {
      props: {
        lyricLines: [{ ...makeLine("海風"), agentId: "v1", agentName: "Mio", songPart: "Verse 1" }],
      },
      global: lyricGlobals,
    });
    try {
      await flushPromises();
      expect(wrapper.findAll(".lp-agent-label").map((label) => label.text())).toEqual([
        "Mio · Verse 1",
      ]);
      settings.preset.hideLyricAgentLabels = true;
      await nextTick();
      await flushPromises();
      expect(wrapper.findAll(".lp-agent-label")).toHaveLength(0);
      settings.preset.hideLyricAgentLabels = false;
      await nextTick();
      await flushPromises();
      expect(wrapper.findAll(".lp-agent-label").map((label) => label.text())).toEqual([
        "Mio · Verse 1",
      ]);
    } finally {
      settings.preset.hideLyricAgentLabels = false;
      wrapper.unmount();
    }
  });
});
