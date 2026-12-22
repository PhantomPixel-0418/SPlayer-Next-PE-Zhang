import { describe, expect, it } from "vitest";

import { normalizeTTMLNamespaces } from "./ttmlNamespace";

describe("TTML 命名空间补全", () => {
  it("声明完整时保持原文不变", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:amll="http://www.example.com/ns/amll"><body><amll:meta key="musicName" value="Song"/></body></tt>`;

    expect(normalizeTTMLNamespaces(content)).toBe(content);
  });

  it("补全缺失的已知与未知命名空间", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="en"><body><amll:meta key="musicName" value="Song"/><foo:bar/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:amll="http://www.example.com/ns/amll"');
    expect(normalized).toContain('xmlns:foo="urn:splayer:foo"');
    expect(normalized).toContain('<amll:meta key="musicName" value="Song"/><foo:bar/>');
  });

  it("不把歌词文本中的冒号当作命名空间前缀", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml"><body><p>Note: Hello</p></body></tt>`;

    expect(normalizeTTMLNamespaces(content)).toBe(content);
  });
});
