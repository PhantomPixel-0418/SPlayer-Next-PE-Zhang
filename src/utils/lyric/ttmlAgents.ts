/**
 * 从 TTML 中提取演唱者名称
 *
 * Apple 的 TTML 常把名称直接写在 `<ttm:agent>` 的文本里，而 lyric-kit 只读取
 * 嵌套的 `<ttm:name>`，这里补上直接文本的回退
 * @param content - TTML 原文
 * @returns 以 agent id 为键的名称表
 */
export const extractTTMLAgentNames = (content: string): Record<string, string> => {
  if (typeof DOMParser === "undefined" || !content.includes("agent")) return {};

  const doc = new DOMParser().parseFromString(content, "application/xml");
  if (doc.querySelector("parsererror")) return {};

  const names: Record<string, string> = {};
  const agents = Array.from(doc.getElementsByTagName("*")).filter(
    (node) => node.localName === "agent" || node.tagName.endsWith(":agent"),
  );
  for (const agent of agents) {
    const id = agent.getAttribute("xml:id") || agent.getAttribute("id");
    if (!id) continue;
    const nameNode = Array.from(agent.children).find(
      (child) => child.localName === "name" || child.tagName.endsWith(":name"),
    );
    const name = (nameNode?.textContent || agent.textContent)?.trim();
    if (name) names[id] = name;
  }
  return names;
};
