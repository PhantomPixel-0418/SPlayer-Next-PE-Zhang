/** 多个名称之间的分隔符 */
const NAME_SEPARATOR = ", ";
/** 最后一个名称前的连接符 */
const LAST_NAME_SEPARATOR = " & ";

/**
 * 把多个演唱者名称组合成通用列表文本
 *
 * 单个名称直接返回，两个用 `&` 连接，三个及以上使用逗号并在最后一项前加 `&`
 * @param names - 演唱者名称列表
 * @returns 组合后的名称文本
 */
export const formatAgentNames = (names: readonly string[]): string => {
  const uniqueNames = names
    .map((name) => name.trim())
    .filter((name, index, all) => Boolean(name) && all.indexOf(name) === index);
  if (uniqueNames.length <= 1) return uniqueNames[0] || "";
  return `${uniqueNames.slice(0, -1).join(NAME_SEPARATOR)}${LAST_NAME_SEPARATOR}${
    uniqueNames[uniqueNames.length - 1]
  }`;
};
