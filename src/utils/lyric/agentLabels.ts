import type { LyricDisplayLine } from "@shared/types/lyrics";

/** 标签分隔符 */
const LABEL_SEPARATOR = " · ";

/**
 * 按行对齐方向组合演唱者与唱段
 *
 * 演唱者始终放在贴边外侧：左对齐行演唱者在左，右对齐对唱行演唱者在右
 * @param line - 当前歌词行
 * @param agentName - 演唱者名称
 * @param part - 唱段名称
 * @returns 组合后的标签文本
 */
const composeLabel = (line: LyricDisplayLine, agentName: string, part: string): string =>
  (line.isDuet ? [part, agentName] : [agentName, part]).filter(Boolean).join(LABEL_SEPARATOR);

/**
 * 计算每行歌词上方需要显示的演唱者与唱段标签
 *
 * 演唱者按身份变化、唱段按名称变化生成标签；
 * 无名演唱者也会占用身份，保证具名演唱者再次出现时重新标注；
 * 不同声部身份显示同名时抑制连续重复标签；
 * 没有演唱者与唱段信息的行不推进状态，避免器乐行打断标签
 * @param lines - 按显示顺序排列的歌词行
 * @returns 与输入等长的标签数组，未变化的行为 undefined
 */
export const buildAgentLabels = (lines: readonly LyricDisplayLine[]): Array<string | undefined> => {
  const labels: Array<string | undefined> = new Array(lines.length).fill(undefined);
  let previousAgentKey = "";
  let previousPart = "";
  let previousShownLabel = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line || line.isBG) continue;
    const agentName = line.agentName?.trim() || "";
    const agentId = line.agentId?.trim() || "";
    const part = line.songPart?.trim() || "";
    const agentKey = agentId || agentName;
    if (!agentKey && !part) continue;
    const agentChanged = Boolean(agentKey) && agentKey !== previousAgentKey;
    const partChanged = Boolean(part) && part !== previousPart;
    if (agentKey) previousAgentKey = agentKey;
    if (part) previousPart = part;
    if (!(agentChanged && agentName) && !partChanged) {
      if (agentChanged) previousShownLabel = "";
      continue;
    }
    const label = composeLabel(line, agentName, part);
    if (!label || label === previousShownLabel) continue;
    labels[index] = label;
    previousShownLabel = label;
  }
  return labels;
};

/**
 * 解析歌词标签应使用的对齐方向
 *
 * 已挂载行优先采用实际计算样式，并把逻辑对齐值映射为物理方向；
 * 未挂载时按声部回退，避免读到空样式
 * @param lineElement - 歌词行元素
 * @param isDuet - 是否为右对齐对唱行
 * @returns 标签的对齐方向
 */
export const resolveAgentLabelAlign = (
  lineElement: Element | null | undefined,
  isDuet: boolean,
): "left" | "right" | "center" => {
  const lineAlign = lineElement?.isConnected ? getComputedStyle(lineElement).textAlign : "";
  if (lineAlign === "start") return "left";
  if (lineAlign === "end") return "right";
  if (lineAlign === "left" || lineAlign === "right" || lineAlign === "center") return lineAlign;
  return isDuet ? "right" : "left";
};

/**
 * 把演唱者与唱段标签写入歌词行的展示副本
 * @param lines - 原始歌词行
 * @param showLabels - 是否显示标签，关闭时清除已有标签
 * @returns 带 agentLabel 的歌词行，无变化时保持原引用
 */
export const annotateAgentLabels = (
  lines: readonly LyricDisplayLine[],
  showLabels = true,
): LyricDisplayLine[] => {
  const labels = showLabels ? buildAgentLabels(lines) : [];
  return lines.map((line, index) => {
    const label = labels[index];
    if (label === line.agentLabel) return line;
    return { ...line, agentLabel: label };
  });
};
