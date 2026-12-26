import type { LyricInput } from "lyric-kit";
import type { LyricData, LyricDisplayLine } from "@shared/types/lyrics";
import type { Track } from "@shared/types/player";

import {
  applyLyricLanguages,
  applyTimestampOffset,
  clampLastLineEnd,
  extractLyricAuthors,
  normalizeLyricLines,
  parseLyric,
} from "lyric-kit";
import { applyLyricExclude } from "@/utils/lyric/lyricStripper";
import { formatAgentNames } from "@/utils/lyric/agentNames";
import { extractTTMLAgents, isChorusAgentId, isGroupAgentType } from "@/utils/lyric/ttmlAgents";
import { normalizeTTMLNamespaces } from "@/utils/lyric/ttmlNamespace";
import { useSettingsStore } from "@/stores/settings";

/**
 * 拆分一行引用的多个演唱者 id
 * @param agentId - TTML 行的 agentId 字段
 * @returns 非空 id 列表
 */
const splitAgentIds = (agentId: string | undefined): string[] =>
  agentId?.trim().split(/\s+/).filter(Boolean) ?? [];

/**
 * 把歌词源解析成可展示的逐字时间轴，切歌提交与预载预热共用同一管线，保证结果逐字节一致
 * @param source - 非空歌词源
 * @param input - 歌词内容
 * @param track - 用于排除与末行时长约束的曲目
 * @returns 解析后的行、作者列表与是否具备逐字时间
 */
export const parseLyricForDisplay = ({
  source,
  input,
  track,
}: {
  source: NonNullable<LyricData>;
  input: LyricInput;
  track: Track | null;
}): { lines: LyricDisplayLine[]; authors: string[]; hasWordTiming: boolean } => {
  const settings = useSettingsStore();
  const content = source.format === "ttml" ? normalizeTTMLNamespaces(input.content) : input.content;
  const result = parseLyric(
    {
      content,
      format: source.format,
      translation: input.translation,
      translationFormat: input.translationFormat,
      romaji: input.romaji,
      romajiFormat: input.romajiFormat,
    },
    {
      detectBackground: settings.lyric.detectBackgroundLyrics,
      preferredLang: settings.locale,
      cleanKangxi: true,
      extractMetadata: true,
    },
  );
  if (source.timeShiftMs) applyTimestampOffset(result.lines, source.timeShiftMs);
  const excluded = applyLyricExclude(result.lines, track);
  normalizeLyricLines(excluded);
  const displayLines: LyricDisplayLine[] = clampLastLineEnd(excluded, track?.duration);
  const usedAgentIds = new Set(displayLines.flatMap((line) => splitAgentIds(line.agentId)));
  const agents = result.metadata.agents;
  const ttmlAgents = source.format === "ttml" ? extractTTMLAgents(content) : undefined;
  const agentTypes = new Map<string, string>();
  // TTML 中的类型优先，缺少时再用 lyric-kit 的解析结果补齐
  for (const sourceAgents of [ttmlAgents ?? {}, agents ?? {}]) {
    for (const [id, agent] of Object.entries(sourceAgents)) {
      if (agent.type && !agentTypes.has(id)) agentTypes.set(id, agent.type);
    }
  }
  const hasOtherGroupAgent = Array.from(agentTypes).some(
    ([id, type]) => isGroupAgentType(type) && !isChorusAgentId(id) && usedAgentIds.has(id),
  );
  // 仅在没有其他 group 声部时，未命名的 v1000/v2000 合唱才回退到歌曲全部歌手
  const trackArtistNames = (track?.artists ?? []).map((artist) => artist.name).filter(Boolean);
  // 未传入曲目时只取首个歌手，避免把 amll:meta 中的多语言别名拼成多位歌手
  const firstMetaArtistName =
    (result.metadata.artist ?? []).map((name) => name.trim()).find(Boolean) ?? "";
  const chorusFallbackName = trackArtistNames.length
    ? formatAgentNames(trackArtistNames)
    : firstMetaArtistName;
  for (const line of displayLines) {
    const agentIds = splitAgentIds(line.agentId);
    const names = agentIds.flatMap((id) => {
      const info = ttmlAgents?.[id];
      if (info?.names.length) return info.names;
      const agent = agents && Object.hasOwn(agents, id) ? agents[id] : undefined;
      return agent?.name ? [agent.name] : [];
    });
    let name = formatAgentNames(names);
    if (!name && !hasOtherGroupAgent && agentIds.some(isChorusAgentId)) {
      name = chorusFallbackName;
    }
    if (name) line.agentName = name;
  }
  let hasWordTiming = false;
  const segmenter = settings.lyric.autoGenerateWordByWord
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;
  for (const line of displayLines) {
    const timed =
      (line.words.length > 1 || ["ttml", "lys", "yrc", "qrc", "krc"].includes(source.format)) &&
      line.words.some((word) => word.endTime > word.startTime);
    if (timed) {
      hasWordTiming = true;
      continue;
    }
    if (!segmenter || line.endTime <= line.startTime) continue;
    const text = line.words.map((word) => word.word).join("");
    const characters = Array.from(segmenter.segment(text), (part) => part.segment);
    if (!characters.length) continue;
    const duration = line.endTime - line.startTime;
    line.words = characters.map((word, index) => ({
      word,
      startTime: line.startTime + Math.round((duration * index) / characters.length),
      endTime: line.startTime + Math.round((duration * (index + 1)) / characters.length),
    }));
    hasWordTiming = true;
  }
  applyLyricLanguages(displayLines);
  const authors = result.metadata.authors?.length
    ? result.metadata.authors
    : extractLyricAuthors(content, source.format);
  return { lines: displayLines, authors, hasWordTiming };
};
