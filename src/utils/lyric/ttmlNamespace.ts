/** 常见 TTML 前缀对应的命名空间 */
const NAMESPACE_URIS: Record<string, string> = Object.assign(Object.create(null), {
  amll: "http://www.example.com/ns/amll",
  itunes: "http://music.apple.com/lyric-ttml-internal",
  ttm: "http://www.w3.org/ns/ttml#metadata",
  tts: "http://www.w3.org/ns/ttml#styling",
});

/** TTML 根元素起始标签 */
const ROOT_TAG_START_PATTERN = /<(?:[A-Za-z_][\w.-]*:)?tt(?=[\s/>])/i;
/** 根元素上已声明的命名空间前缀 */
const PREFIX_DECL_PATTERN = /\bxmlns:([A-Za-z_][\w.-]*)\s*=/g;

/**
 * 收集正则匹配到的命名空间前缀
 * @param source - 待扫描文本
 * @param pattern - 带捕获组的前缀正则
 * @returns 去重后的前缀集合
 */
const collectPrefixes = (source: string, pattern: RegExp): Set<string> => {
  const prefixes = new Set<string>();
  for (const match of source.matchAll(pattern)) {
    if (match[1]) prefixes.add(match[1]);
  }
  return prefixes;
};

/**
 * 查找标签结束的 `>`，忽略属性值引号内的字符
 * @param content - 待扫描文本
 * @param start - 起始 `<` 的位置
 * @returns 结束位置，找不到时返回 -1
 */
const findTagEnd = (content: string, start: number): number => {
  let quote = "";
  for (let i = start + 1; i < content.length; i++) {
    const char = content[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return i;
    }
  }
  return -1;
};

/**
 * 提取文本中的标签片段，跳过注释与 CDATA 中的伪标签
 * @param content - 待扫描文本
 * @returns 标签片段列表
 */
const collectTags = (content: string): string[] => {
  const tags: string[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const start = content.indexOf("<", cursor);
    if (start < 0) break;
    if (content.startsWith("<!--", start)) {
      const end = content.indexOf("-->", start + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    if (content.startsWith("<![CDATA[", start)) {
      const end = content.indexOf("]]>", start + 9);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    const end = findTagEnd(content, start);
    if (end < 0) break;
    tags.push(content.slice(start, end + 1));
    cursor = end + 1;
  }
  return tags;
};

/**
 * 去除标签中引号包裹的属性值，避免把属性值内容误判为命名空间前缀
 * @param tag - 标签文本
 * @returns 仅保留标签结构与属性名的文本
 */
const stripQuotedValues = (tag: string): string => tag.replace(/"[^"]*"|'[^']*'/g, "");

/**
 * 收集标签中实际使用的命名空间前缀
 * @param content - TTML 原文
 * @returns 去重后的前缀集合，不包含 XML 内建前缀
 */
const collectUsedPrefixes = (content: string): Set<string> => {
  const prefixes = new Set<string>();
  const prefixUsePattern = /(?:<\/?|\s)([A-Za-z_][\w.-]*):[A-Za-z_]/g;
  for (const tag of collectTags(content)) {
    for (const prefix of collectPrefixes(stripQuotedValues(tag), prefixUsePattern)) {
      if (prefix !== "xml" && prefix !== "xmlns") prefixes.add(prefix);
    }
  }
  return prefixes;
};

/**
 * 补全 TTML 根元素缺失的命名空间声明
 *
 * 部分真实歌词文件使用了 `amll:` 等前缀却忘记声明 `xmlns:amll`，
 * 严格 XML 解析会直接报错，导致整首歌词无法展示
 * @param content - TTML 原文
 * @returns 补全缺失声明后的内容；无需修复时保持原字符串
 */
export const normalizeTTMLNamespaces = (content: string): string => {
  const startMatch = ROOT_TAG_START_PATTERN.exec(content);
  if (!startMatch) return content;
  const tagStart = startMatch.index;
  const tagEnd = findTagEnd(content, tagStart);
  if (tagEnd < 0) return content;
  const rootTag = content.slice(tagStart, tagEnd + 1);
  const declared = collectPrefixes(stripQuotedValues(rootTag), PREFIX_DECL_PATTERN);
  const missing = Array.from(collectUsedPrefixes(content))
    .filter((prefix) => !declared.has(prefix))
    .sort();
  if (!missing.length) return content;

  const declarations = missing
    .map((prefix) => ` xmlns:${prefix}="${NAMESPACE_URIS[prefix] ?? `urn:splayer:${prefix}`}"`)
    .join("");
  const closingIndex = rootTag.endsWith("/>") ? rootTag.length - 2 : rootTag.length - 1;
  const repairedRoot = `${rootTag.slice(0, closingIndex)}${declarations}${rootTag.slice(
    closingIndex,
  )}`;
  return `${content.slice(0, tagStart)}${repairedRoot}${content.slice(tagEnd + 1)}`;
};
