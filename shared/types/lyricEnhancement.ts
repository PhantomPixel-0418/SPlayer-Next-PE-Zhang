import type { LyricLine } from "lyric-kit";

/** 发音增强粒度：逐行只产出 romanLyric，逐字产出 word.romanWord */
export type PronunciationGranularity = "line" | "word";

/** 增强后的歌词行：在 lyric-kit 行类型上附加生成来源标记，原文与时序不改写 */
export interface EnhancedLyricLine extends LyricLine {
  /** 自动补充的翻译及目标语言 */
  generatedTranslation?: { method: "llm"; language: string };
  /** 自动补充或重新分词的发音 */
  generatedPronunciation?: { method: "llm" };
  /** 自动补充的注音（日语假名） */
  generatedRuby?: { method: "llm" };
  /** 发音含显式分隔空格，提升为主文字时保留排版，渲染器不再自动补空格 */
  preserveRomanizationSpacing?: boolean;
}

/** 当前歌词版本的展示增强请求 */
export interface LyricEnhancementRequest {
  versionKey: string;
  locale: string;
  lines: EnhancedLyricLine[];
  translate: boolean;
  /** 是否补充缺失的发音 */
  pronunciation: boolean;
  /** 发音增强粒度，pronunciation 为 true 时生效 */
  pronunciationGranularity: PronunciationGranularity;
  /** 是否补充缺失的注音（日语假名） */
  ruby: boolean;
}

/** 增强结果保留原歌词时序，只更新翻译和发音 */
export interface LyricEnhancementResult {
  lines: EnhancedLyricLine[];
  warnings: string[];
}

/** 歌词增强 IPC，仅主进程接触密钥和磁盘缓存 */
export interface LyricEnhancementApi {
  /** 播放器歌词增强，可按 requestId 取消在途或排队请求 */
  enhance: (
    request: LyricEnhancementRequest,
    requestId?: string,
  ) => Promise<LyricEnhancementResult>;
  /** 识曲候选预览增强，由主进程独立计算预览并发配额 */
  preview: (
    request: LyricEnhancementRequest,
    requestId?: string,
  ) => Promise<LyricEnhancementResult>;
  /** 下一首歌词预热增强，使用独立预热配额并支持按 requestId 取消 */
  preheat: (
    request: LyricEnhancementRequest,
    requestId?: string,
  ) => Promise<LyricEnhancementResult>;
  cancel: (requestId: string) => void;
  clearCache: () => Promise<void>;
}
