/**
 * 听歌识曲（Recognition）共享类型
 */

/** 采集来源 */
export type RecognitionSource = "system" | "microphone";

/** 识别流程阶段 */
export type RecognitionPhase =
  "idle" | "capturing" | "fingerprinting" | "matching" | "done" | "error";

/** 识别错误码 */
export type RecognitionErrorCode =
  | "unsupported"
  | "no-device"
  | "permission-denied"
  | "capture-failed"
  | "silent-input"
  | "network"
  | "afp-unavailable"
  | "unknown";

/** 识别候选 */
export interface RecognitionCandidate {
  /** 歌曲 id */
  songId: string;
  title: string;
  artists: string[];
  album?: string;
  cover?: string;
  /** 命中的音频片段在候选歌曲中的起始位置（毫秒）；接口未给出时为 null */
  startTime?: number | null;
  /**
   * 结果产生时推算的候选歌曲播放位置（毫秒）
   * 未识别出位置时为 null
   */
  positionAtResult?: number | null;
}

/** 识别错误 */
export interface RecognitionError {
  code: RecognitionErrorCode;
  message: string;
}

/** 广播给渲染进程的识别事件 */
export interface RecognitionEvent {
  /** 本轮识别标识，渲染进程据此过滤过期事件 */
  runId: string;
  phase: RecognitionPhase;
  /** capturing 阶段的音量（RMS，0-1） */
  level?: number;
  /** done 阶段的候选列表 */
  candidates?: RecognitionCandidate[];
  /** error 阶段的错误信息 */
  error?: RecognitionError;
}

/** 启动识别会话的配置 */
export interface RecognitionConfig {
  /** 本轮识别标识，由渲染进程生成并随事件回传 */
  runId: string;
  source: RecognitionSource;
  /** 最大采集时长（毫秒） */
  durationMs: number;
}

/** 预加载脚本暴露的识别 API */
export interface RecognitionApi {
  isSupported: () => Promise<boolean>;
  start: (config: RecognitionConfig) => Promise<unknown>;
  cancel: (runId?: string) => Promise<unknown>;
  submitPcm: (pcm: Float32Array, runId: string) => Promise<unknown>;
  onEvent: (callback: (event: RecognitionEvent) => void) => () => void;
}
