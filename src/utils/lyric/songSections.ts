import type { LyricDisplayLine } from "@shared/types/lyrics";

/** 播放条上的唱段标记 */
export interface LyricSongSection {
  /** 唱段起始时间（毫秒） */
  time: number;
  /** 唱段名称，如 Verse 1 */
  part: string;
  /** 唱段内首个具名演唱者，用于悬浮详情 */
  agentName?: string;
}

/**
 * 从歌词行提取唱段起始点，供播放条显示
 *
 * 同一唱段只在名称变化时生成标记，背景行不参与；
 * 演唱者取该唱段内首个有名称的行，避免首行缺名时丢失详情；
 * 首个唱段也作为起点显示，便于从 Intro 开始查看分段
 * @param lines - 展示层歌词行
 * @returns 按歌词顺序排列的唱段列表
 */
export const buildSongSections = (lines: readonly LyricDisplayLine[]): LyricSongSection[] => {
  const sections: LyricSongSection[] = [];
  let currentPart = "";
  let current: LyricSongSection | null = null;
  for (const line of lines) {
    if (line.isBG) continue;
    const part = line.songPart?.trim() || "";
    if (!part) continue;
    if (part !== currentPart) {
      current = { time: line.startTime, part };
      sections.push(current);
      currentPart = part;
    }
    if (!current) continue;
    const agentName = line.agentName?.trim();
    if (agentName && !current.agentName) current.agentName = agentName;
  }
  return sections;
};
