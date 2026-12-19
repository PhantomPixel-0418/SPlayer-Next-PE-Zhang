import { reactive } from "vue";
import type { LyricData } from "@shared/types/lyrics";

type LyricSourceInfo = NonNullable<LyricData>;

/** 按歌曲与歌词源缓存的实时偏移，避免非当前候选读取过期的设置快照 */
const offsets = reactive<Record<string, number>>({});
/** 偏移缓存容量上限，超出时按写入顺序淘汰最旧条目 */
const MAX_OFFSET_CACHE_SIZE = 200;

/**
 * 歌词偏移存储键中的歌词源标识，与主进程 nowPlaying 保持一致
 * @param source - 歌词来源
 * @returns 歌词源标识
 */
export const lyricOffsetSourceKey = (source: LyricSourceInfo): string =>
  source.source === "online" && source.platform ? `online:${source.platform}` : source.source;

/**
 * 判断两个歌词源是否共用同一偏移存储键
 * @param a - 歌词来源
 * @param b - 歌词来源
 * @returns 来源键是否一致
 */
export const isSameLyricOffsetSource = (a: LyricSourceInfo, b: LyricSourceInfo): boolean =>
  lyricOffsetSourceKey(a) === lyricOffsetSourceKey(b);

/**
 * 生成歌词偏移缓存键
 * @param trackId - 曲目 id
 * @param source - 歌词来源
 * @returns 缓存键
 */
const offsetCacheKey = (trackId: string, source: LyricSourceInfo): string =>
  `${trackId}|${lyricOffsetSourceKey(source)}`;

/**
 * 记录主进程通知的当前曲目歌词偏移
 * @param trackId - 曲目 id
 * @param source - 当前歌词来源
 * @param offsetMs - 偏移毫秒数
 */
export const rememberLyricOffset = (
  trackId: string,
  source: LyricSourceInfo,
  offsetMs: number,
): void => {
  const key = offsetCacheKey(trackId, source);
  // 重新写入时移到队尾，按最近写入顺序淘汰旧条目
  delete offsets[key];
  offsets[key] = offsetMs;
  const keys = Object.keys(offsets);
  for (let i = 0; i < keys.length - MAX_OFFSET_CACHE_SIZE; i++) {
    delete offsets[keys[i]];
  }
};

/**
 * 读取指定歌曲与歌词源的歌词偏移，优先使用实时缓存
 * @param trackId - 曲目 id
 * @param source - 歌词来源
 * @param fallback - 持久化配置中的偏移映射
 * @returns 偏移毫秒数
 */
export const getLyricOffset = (
  trackId: string,
  source: LyricSourceInfo,
  fallback: Record<string, number>,
): number => {
  const key = offsetCacheKey(trackId, source);
  if (Object.prototype.hasOwnProperty.call(offsets, key)) return offsets[key];
  return fallback[key] ?? 0;
};
