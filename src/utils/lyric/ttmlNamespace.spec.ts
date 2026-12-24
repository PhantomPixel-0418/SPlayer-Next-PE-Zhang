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

  it("不把属性值中的冒号当作命名空间前缀", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml"><body><amll:meta key="musicName" value="A Note:Value" title='Also C:Value'/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:amll="http://www.example.com/ns/amll"');
    expect(normalized).not.toContain("xmlns:Note");
    expect(normalized).not.toContain("xmlns:C");
  });

  it("忽略注释中的引号并补全命名空间", () => {
    const content = `<tt><!-- don't --><body><amll:meta/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:amll="http://www.example.com/ns/amll"');
    expect(normalized).toContain("<!-- don't -->");
  });

  it("忽略 CDATA 中的引号与伪标签", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml"><body><p><![CDATA[it's <foo:bar/>]]></p><amll:meta key="musicName" value="Song"/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:amll="http://www.example.com/ns/amll"');
    expect(normalized).not.toContain("xmlns:foo");
    expect(normalized).toContain("<![CDATA[it's <foo:bar/>]]>");
  });

  it("根标签属性值中的 xmlns 字面量不视为已声明", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml" note='xmlns:amll="fake"'><body><amll:meta key="musicName" value="Song"/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:amll="http://www.example.com/ns/amll"');
  });

  it("同名原型属性前缀按未知前缀补全", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml"><body><__proto__:meta/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain('xmlns:__proto__="urn:splayer:__proto__"');
    expect(normalized).not.toContain("[object Object]");
  });

  it("根标签属性值包含大于号时仍能识别完整标签", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml" amll:note="A > B" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><amll:meta key="musicName" value="Song"/></body></tt>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toContain(
      'amll:note="A > B" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:amll="http://www.example.com/ns/amll">',
    );
    expect(normalized.match(/xmlns:ttm=/g)).toHaveLength(1);
  });

  it("自闭合根标签同样补全缺失命名空间", () => {
    const content = `<tt xmlns="http://www.w3.org/ns/ttml" amll:note="A > B"/>`;
    const normalized = normalizeTTMLNamespaces(content);

    expect(normalized).toBe(
      `<tt xmlns="http://www.w3.org/ns/ttml" amll:note="A > B" xmlns:amll="http://www.example.com/ns/amll"/>`,
    );
  });
});
