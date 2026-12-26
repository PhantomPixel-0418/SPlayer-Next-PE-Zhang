import { describe, expect, it, vi } from "vitest";

import { extractTTMLAgents, isChorusAgentId, isGroupAgentType } from "./ttmlAgents";

/** 包含多个名称、直接文本与合唱 id 的 TTML 片段 */
const TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <head>
    <metadata>
      <ttm:agent type="person" xml:id="__proto__">
        <ttm:name type="full">A</ttm:name>
        <ttm:name type="alias">Alias</ttm:name>
      </ttm:agent>
      <ttm:agent type="person" xml:id="v2">Kei</ttm:agent>
      <ttm:agent type=" Group " xml:id="v1000"/>
    </metadata>
  </head>
  <body><div><p begin="0s" end="1s">lyric</p></div></body>
</tt>`;

describe("提取 TTML 演唱者信息", () => {
  it("读取多个嵌套名称、直接文本与实体类型", () => {
    const agents = extractTTMLAgents(TTML);

    expect(Object.getPrototypeOf(agents)).toBeNull();
    expect(agents["__proto__"]).toEqual({ names: ["A", "Alias"], type: "person" });
    expect(agents.v2).toEqual({ names: ["Kei"], type: "person" });
    expect(agents.v1000).toEqual({ names: [], type: "group" });
  });

  it("识别 Apple 惯例的合唱 id", () => {
    expect(isChorusAgentId("v1000")).toBe(true);
    expect(isChorusAgentId("v2000")).toBe(true);
    expect(isChorusAgentId("V1000")).toBe(true);
    expect(isChorusAgentId("v1")).toBe(false);
    expect(isChorusAgentId("v1001")).toBe(false);
  });

  it("归一化实体类型并识别 group", () => {
    expect(isGroupAgentType(" Group ")).toBe(true);
    expect(isGroupAgentType("group")).toBe(true);
    expect(isGroupAgentType("person")).toBe(false);
    expect(isGroupAgentType(undefined)).toBe(false);
  });

  it("直接文本合并普通文本与 CDATA 且不插入分隔符", () => {
    const attributes: Record<string, string> = { "xml:id": "v2", type: "person" };
    const agent = {
      localName: "agent",
      tagName: "ttm:agent",
      getAttribute: (name: string) => attributes[name] ?? null,
      attributes: [
        { localName: "type", value: "person" },
        { localName: "id", value: "v2" },
      ],
      getElementsByTagName: () => [],
      childNodes: [
        { nodeType: 3, textContent: "Ke" },
        { nodeType: 4, textContent: "i" },
      ],
    };
    const fakeDocument = {
      querySelector: () => null,
      getElementsByTagName: () => [agent],
    } as unknown as Document;
    const spy = vi.spyOn(DOMParser.prototype, "parseFromString").mockReturnValue(fakeDocument);
    try {
      expect(extractTTMLAgents("<ttm:agent>").v2).toEqual({ names: ["Kei"], type: "person" });
    } finally {
      spy.mockRestore();
    }
  });

  it("无法解析时返回空的无原型表", () => {
    const agents = extractTTMLAgents("<ttm:agent>");

    expect(Object.getPrototypeOf(agents)).toBeNull();
    expect(Object.keys(agents)).toHaveLength(0);
  });
});
