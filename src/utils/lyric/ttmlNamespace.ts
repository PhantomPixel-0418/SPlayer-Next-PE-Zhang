/** 常见 TTML 前缀对应的命名空间 */
const NAMESPACE_URIS: Record<string, string> = {
  amll: "http://www.example.com/ns/amll",
  itunes: "http://music.apple.com/lyric-ttml-internal",
  ttm: "http://www.w3.org/ns/ttml#metadata",
  tts: "http://www.w3.org/ns/ttml#styling",
};

/** TTML 根元素起始标签 */
const ROOT_TAG_PATTERN = /<(?:[A-Za-z_][\w.-]*:)?tt\b[^>]*>/i;
/** 标签中使用的命名空间前缀 */
const PREFIX_USE_PATTERN = /(?:<\/?|\s)([A-Za-z_][\w.-]*):[A-Za-z_]/g;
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
 * 收集标签中实际使用的命名空间前缀
 * @param content - TTML 原文
 * @returns 去重后的前缀集合，不包含 XML 内建前缀
 */
const collectUsedPrefixes = (content: string): Set<string> => {
  const prefixes = new Set<string>();
  for (const tag of content.match(/<[^>]+>/g) ?? []) {
    for (const prefix of collectPrefixes(tag, PREFIX_USE_PATTERN)) {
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
  const rootMatch = ROOT_TAG_PATTERN.exec(content);
  if (!rootMatch) return content;
  const rootTag = rootMatch[0];
  const declared = collectPrefixes(rootTag, PREFIX_DECL_PATTERN);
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
  return `${content.slice(0, rootMatch.index)}${repairedRoot}${content.slice(
    rootMatch.index + rootTag.length,
  )}`;
};
