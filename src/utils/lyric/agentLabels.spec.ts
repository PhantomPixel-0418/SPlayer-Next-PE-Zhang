import { afterEach, describe, expect, it } from "vitest";
import type { LyricDisplayLine } from "@shared/types/lyrics";

import { annotateAgentLabels, buildAgentLabels, resolveAgentLabelAlign } from "./agentLabels";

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

describe("歌词演唱者与唱段标签", () => {
  it("按左右位置组合演唱者与唱段", () => {
    const labels = buildAgentLabels([
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ songPart: "Verse 1", agentName: "B", isDuet: true }),
      makeLine({ songPart: "Chorus", agentName: "B" }),
      makeLine({ songPart: "Chorus", agentName: "B" }),
    ]);

    expect(labels).toEqual(["A · Verse 1", undefined, "Verse 1 · B", "B · Chorus", undefined]);
  });

  it("唱段变化时即使演唱者不变也重新标注", () => {
    const labels = buildAgentLabels([
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ songPart: "Chorus", agentName: "A" }),
    ]);

    expect(labels).toEqual(["A · Verse 1", "A · Chorus"]);
  });

  it("无名演唱者之后具名演唱者再次出现时重新标注", () => {
    const labels = buildAgentLabels([
      makeLine({ agentId: "v1", agentName: "A", songPart: "Verse 1" }),
      makeLine({ agentId: "v2", songPart: "Verse 1" }),
      makeLine({ agentId: "v1", agentName: "A", songPart: "Verse 1" }),
      makeLine({ agentId: "v2", songPart: "Chorus" }),
      makeLine({ agentId: "v1", agentName: "A", songPart: "Chorus" }),
    ]);

    expect(labels).toEqual(["A · Verse 1", undefined, "A · Verse 1", "Chorus", "A · Chorus"]);
  });

  it("只有唱段时输出纯唱段标签", () => {
    const labels = buildAgentLabels([
      makeLine({ songPart: "Verse 1" }),
      makeLine({ songPart: "Verse 1" }),
      makeLine({ agentId: "v2", songPart: "Chorus" }),
      makeLine({ agentName: "B" }),
    ]);

    expect(labels).toEqual(["Verse 1", undefined, "Chorus", "B"]);
  });

  it("忽略背景行且不推进变化状态", () => {
    const labels = buildAgentLabels([
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ isBG: true, songPart: "Chorus", agentName: "B" }),
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ songPart: "Chorus", agentName: "A" }),
    ]);

    expect(labels).toEqual(["A · Verse 1", undefined, undefined, "A · Chorus"]);
  });

  it("无演唱者与唱段信息的行不重置状态", () => {
    const labels = buildAgentLabels([
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine(),
      makeLine({ songPart: "Verse 1", agentName: "A" }),
      makeLine({ songPart: "Verse 1", agentName: "B" }),
    ]);

    expect(labels).toEqual(["A · Verse 1", undefined, undefined, "B · Verse 1"]);
  });

  it("不同声部身份显示同名时不重复标注", () => {
    const labels = buildAgentLabels([
      makeLine({ agentId: "v1", agentName: "Jony J", songPart: "Verse 1" }),
      makeLine({ agentId: "v1000", agentName: "Jony J", songPart: "Verse 1" }),
      makeLine({ agentId: "v1", agentName: "Jony J", songPart: "Verse 1" }),
      makeLine({ agentId: "v2", songPart: "Verse 1" }),
      makeLine({ agentId: "v1", agentName: "Jony J", songPart: "Verse 1" }),
    ]);

    expect(labels).toEqual([
      "Jony J · Verse 1",
      undefined,
      undefined,
      undefined,
      "Jony J · Verse 1",
    ]);
  });

  it("标注时清除旧标签并保留无标签行的引用", () => {
    const first = makeLine({ songPart: "Verse 1", agentName: "A" });
    const second = makeLine({ songPart: "Verse 1", agentName: "A" });
    const [labeledFirst, labeledSecond] = annotateAgentLabels([first, second]);

    expect(labeledFirst.agentLabel).toBe("A · Verse 1");
    expect(labeledSecond).toBe(second);
  });

  it("关闭标签时清除已有标签并保留无标签行引用", () => {
    const labeled = makeLine({ songPart: "Verse 1", agentName: "A", agentLabel: "A · Verse 1" });
    const plain = makeLine();
    const [cleared, untouched] = annotateAgentLabels([labeled, plain], false);

    expect(cleared.agentLabel).toBeUndefined();
    expect(cleared).not.toBe(labeled);
    expect(untouched).toBe(plain);
  });
});

describe("resolveAgentLabelAlign", () => {
  const attached: HTMLElement[] = [];
  const mountElement = (align: string): HTMLElement => {
    const element = document.createElement("div");
    element.style.textAlign = align;
    document.body.appendChild(element);
    attached.push(element);
    return element;
  };

  afterEach(() => {
    for (const element of attached.splice(0)) element.remove();
  });

  it("把逻辑对齐值映射为物理方向", () => {
    expect(resolveAgentLabelAlign(mountElement("start"), true)).toBe("left");
    expect(resolveAgentLabelAlign(mountElement("end"), false)).toBe("right");
  });

  it("采用实际计算的对齐方向", () => {
    expect(resolveAgentLabelAlign(mountElement("center"), true)).toBe("center");
    expect(resolveAgentLabelAlign(mountElement("left"), true)).toBe("left");
    expect(resolveAgentLabelAlign(mountElement("right"), false)).toBe("right");
  });

  it("未挂载时按声部回退", () => {
    expect(resolveAgentLabelAlign(document.createElement("div"), true)).toBe("right");
    expect(resolveAgentLabelAlign(null, false)).toBe("left");
  });
});
