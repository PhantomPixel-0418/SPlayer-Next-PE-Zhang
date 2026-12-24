import { uniqueAgentNames } from "./agentNames";

/** TTML 演唱者信息 */
export interface TTMLAgentInfo {
  /** 名称可能由多个 `<ttm:name>` 组成 */
  names: string[];
  /** TTML 实体类型，如 person、group、other */
  type?: string;
}

/**
 * 判断是否为 Apple 惯例的合唱声部 id
 * @param id - TTML agent id
 * @returns v1000、v2000 等合唱声部返回 true
 */
export const isChorusAgentId = (id: string): boolean => /^v[1-9]0{3,}$/i.test(id);

/**
 * 归一化 TTML 实体类型
 * @param type - TTML 实体类型
 * @returns 小写类型，空值返回 undefined
 */
const normalizeAgentType = (type: string | undefined): string | undefined =>
  type?.trim().toLowerCase() || undefined;

/**
 * 判断 TTML 实体类型是否为合唱组合
 * @param type - TTML 实体类型
 * @returns 归一化后为 group 时返回 true
 */
export const isGroupAgentType = (type: string | undefined): boolean =>
  normalizeAgentType(type) === "group";

/**
 * 创建无原型表，避免 `__proto__` 等 id 与 Object 原型成员冲突
 * @returns 无原型映射表
 */
const createAgentMap = (): Record<string, TTMLAgentInfo> =>
  Object.create(null) as Record<string, TTMLAgentInfo>;

/**
 * 读取元素的命名空间无关属性
 * @param element - 目标元素
 * @param localName - 属性本地名
 * @returns 属性值，不存在时为空字符串
 */
const getAttributeByLocalName = (element: Element, localName: string): string =>
  Array.from(element.attributes).find((attribute) => attribute.localName === localName)?.value ||
  "";

/**
 * 从 TTML 中提取演唱者信息
 *
 * Apple 的 TTML 常把名称直接写在 `<ttm:agent>` 的文本里，而 lyric-kit 只读取
 * 第一个嵌套的 `<ttm:name>`，这里补上多个名称与直接文本的回退
 * @param content - TTML 原文
 * @returns 以 agent id 为键的演唱者信息表
 */
export const extractTTMLAgents = (content: string): Record<string, TTMLAgentInfo> => {
  if (typeof DOMParser === "undefined" || !content.includes("agent")) return createAgentMap();

  const doc = new DOMParser().parseFromString(content, "application/xml");
  if (doc.querySelector("parsererror")) return createAgentMap();

  const agents = createAgentMap();
  const agentElements = Array.from(doc.getElementsByTagName("*")).filter(
    (node) => node.localName === "agent" || node.tagName.endsWith(":agent"),
  );
  for (const agent of agentElements) {
    const id =
      agent.getAttribute("xml:id") ||
      agent.getAttribute("id") ||
      getAttributeByLocalName(agent, "id");
    if (!id) continue;

    const names = uniqueAgentNames(
      Array.from(agent.getElementsByTagName("*"))
        .filter((node) => node.localName === "name" || node.tagName.endsWith(":name"))
        .map((node) => node.textContent || ""),
    );

    const directText = Array.from(agent.childNodes)
      .filter((node) => node.nodeType === 3 || node.nodeType === 4)
      .map((node) => node.textContent || "")
      .join("")
      .trim();
    if (!names.length && directText) names.push(directText);

    agents[id] = {
      names,
      type: normalizeAgentType(getAttributeByLocalName(agent, "type")),
    };
  }
  return agents;
};
