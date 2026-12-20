import { describe, expect, it } from "vitest";

import { extractTTMLAgentNames } from "./ttmlAgents";

/** 包含嵌套名称、直接文本与特殊 id 的 TTML 片段 */
const TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <head>
    <metadata>
      <ttm:agent type="person" xml:id="__proto__"><ttm:name>A</ttm:name></ttm:agent>
      <ttm:agent type="person" xml:id="v2">Kei</ttm:agent>
    </metadata>
  </head>
  <body><div><p begin="0s" end="1s">lyric</p></div></body>
</tt>`;

describe("提取 TTML 演唱者名称", () => {
  it("读取嵌套名称与直接文本，并用无原型表保存特殊 id", () => {
    const names = extractTTMLAgentNames(TTML);

    expect(Object.getPrototypeOf(names)).toBeNull();
    expect(names["__proto__"]).toBe("A");
    expect(names.v2).toBe("Kei");
  });

  it("无法解析时返回空的无原型表", () => {
    const names = extractTTMLAgentNames("<ttm:agent>");

    expect(Object.getPrototypeOf(names)).toBeNull();
    expect(Object.keys(names)).toHaveLength(0);
  });
});
