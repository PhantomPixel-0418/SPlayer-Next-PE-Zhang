import path from "node:path";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";
import { defaultCacheDir } from "@main/utils/paths";
import { mediaLog } from "@main/utils/logger";
import { getActiveAiModel } from "@main/services/ai/model";
import {
  createLyricEnhancementService,
  type LyricEnhancementCategory,
} from "./lyricEnhancementService";

const service = createLyricEnhancementService({
  cacheDir: path.join(defaultCacheDir, "lyric-enhancement"),
  getActiveAiModel,
  fetch,
  log: mediaLog,
});

/**
 * 对当前歌词执行展示增强
 * @param request - 歌词增强请求
 * @param signal - 取消信号
 * @param options - 主进程核定的请求类别
 * @returns 增强后的歌词及警告
 */
export const enhanceLyrics = (
  request: LyricEnhancementRequest,
  signal?: AbortSignal,
  options?: { preview?: boolean; category?: LyricEnhancementCategory },
) => service.enhanceLyrics(request, signal, options);
export const clearLyricEnhancementCache = service.clearLyricEnhancementCache;
export type { LyricEnhancementCategory } from "./lyricEnhancementService";
