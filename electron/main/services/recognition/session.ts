/**
 * 听歌识曲会话：持有原生采集会话，驱动 采集 → 指纹 → 匹配 → 结果 的状态机，
 * 并通过 recognition:event 广播进度
 *
 * 原生采集按 3 秒分块回传增量 PCM，会话将分块追加为累计缓冲，每次尝试提交从采集开始到当前分块的完整片段，
 * 这样 3 秒没有结果时还能继续用 6/9/12/15 秒音频匹配
 */

import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { systemPreferences } from "electron";
import { loadNativeModule } from "@main/utils/nativeLoader";
import { broadcast } from "@main/utils/broadcast";
import { getPlayer } from "@main/services/engine";
import { recognitionLog } from "@main/utils/logger";
import type { JsCaptureEvent } from "@splayer/audio-capture";
import { matchAudio, type MatchedSong } from "./match";
import { fingerprintPcm, isAfpAvailable } from "./fingerprint";
import type {
  RecognitionCandidate,
  RecognitionConfig,
  RecognitionErrorCode,
  RecognitionEvent,
} from "@shared/types/recognition";

type AudioCaptureModule = typeof import("@splayer/audio-capture");
type CaptureSessionInstance = InstanceType<AudioCaptureModule["AudioCaptureSession"]>;

/** 单次匹配提交的音频长度（秒）；shazam_v2 按 3 秒帧校验指纹 */
const ATTEMPT_DURATION_SECONDS = 3;
const ATTEMPT_SAMPLES = ATTEMPT_DURATION_SECONDS * 8000;
/** 单次识别的最大采集时长（毫秒） */
const MAX_DURATION_MS = 16_000;
/** 静音判定阈值（8 kHz 单声道 RMS） */
const SILENCE_RMS_THRESHOLD = 0.005;
/** 匹配窗口：3 秒窗口、1 秒步长滑动，供渲染进程麦克风路径使用 */
const WINDOW_SAMPLES = 3 * 8000;
const STEP_SAMPLES = 1 * 8000;
/** 单轮 PCM 提交最多匹配次数，与接口 times 上限一致 */
const MAX_PCM_MATCH_ATTEMPTS = 5;

let audioCapture: AudioCaptureModule | null = null;

/** 惰性加载 audio-capture 原生模块 */
const getAudioCapture = (): AudioCaptureModule | null => {
  if (audioCapture) return audioCapture;
  audioCapture = loadNativeModule<AudioCaptureModule>("audio-capture.node", "audio-capture");
  return audioCapture;
};

/** 当前原生采集会话 */
let activeSession: CaptureSessionInstance | null = null;
/** 当前渐进式识别状态 */
let activeProgressive: ProgressiveSession | null = null;
/** 渲染进程 PCM 匹配请求的取消控制器 */
let activePcmMatch: AbortController | null = null;
/** 采集系统声音前是否正在播放，结束后恢复 */
let wasPlaying = false;
/** 会话令牌：start / submit / cancel 时递增，指纹与匹配步骤据此识别取消 */
let sessionToken = 0;
/** 当前识别轮次标识，用于拒绝过期轮次的 PCM 提交与取消 */
let currentRunId: string | null = null;
/** 最近已结束的识别轮次，阻止已取消或已完成轮次的迟到操作 */
const endedRunIds = new Set<string>();
/** 已结束轮次记录上限，避免长期运行后无限增长 */
const MAX_ENDED_RUN_IDS = 16;

/** 记录已结束的轮次并按插入顺序淘汰最旧记录 */
const rememberEndedRunId = (runId: string | null): void => {
  if (!runId) return;
  endedRunIds.delete(runId);
  endedRunIds.add(runId);
  while (endedRunIds.size > MAX_ENDED_RUN_IDS) {
    const oldest = endedRunIds.values().next().value;
    if (oldest === undefined) break;
    endedRunIds.delete(oldest);
  }
};

/** 保留渲染进程传入的轮次标识，缺失或为空白时兜底生成 */
const normalizeRunId = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value : randomBytes(8).toString("hex");

/** 推送识别事件；level 属于高频事件，仅在窗口可见时广播 */
const emit = (runId: string, event: Omit<RecognitionEvent, "runId">): void => {
  broadcast("recognition:event", { runId, ...event }, event.phase === "capturing");
};

/** 将原生错误码映射为共享错误码 */
const mapErrorCode = (code?: string): RecognitionErrorCode => {
  switch (code) {
    case "unsupported":
      return "unsupported";
    case "no-device":
      return "no-device";
    case "permission-denied":
      return "permission-denied";
    case "capture-failed":
      return "capture-failed";
    default:
      return "unknown";
  }
};

/** 8 kHz 单声道样本的 RMS 音量 */
const rms = (pcm: Float32Array): number => {
  let energy = 0;
  for (let i = 0; i < pcm.length; i++) {
    energy += pcm[i] * pcm[i];
  }
  return Math.sqrt(energy / Math.max(1, pcm.length));
};

/** 指纹输入的期望 RMS：低音量回采经增益补偿后接近该值 */
const TARGET_RMS = 0.1;
/** 增益上限，避免把近静音放大成噪声指纹 */
const MAX_GAIN = 50;

/**
 * 音量归一化：系统音量过低时回采信号很弱，AFP 峰值拾取几乎找不到特征，
 * 导致识别率低。仅在信号偏弱时放大到目标 RMS，过强时保持原样
 * @param pcm - 8 kHz 单声道样本
 * @returns 归一化后的样本
 */
const normalizeLevel = (pcm: Float32Array): Float32Array => {
  const current = rms(pcm);
  if (current <= 0) return pcm;
  const gain = Math.min(MAX_GAIN, TARGET_RMS / current);
  if (gain <= 1) return pcm;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    out[i] = pcm[i] * gain;
  }
  return out;
};

/** 结束会话并恢复播放，同时确保原生采集实例已停止 */
const finishSession = (): void => {
  rememberEndedRunId(currentRunId);
  currentRunId = null;
  activeProgressive?.abort.abort();
  activePcmMatch?.abort();
  activePcmMatch = null;
  activeSession?.cancel();
  activeSession = null;
  activeProgressive = null;
  if (wasPlaying) {
    wasPlaying = false;
    getPlayer()
      .play()
      .catch((error) => recognitionLog.error("恢复播放失败:", error));
  }
};

const emitError = (runId: string, code: RecognitionErrorCode, message: string): void => {
  recognitionLog.warn(`识别失败 [${code}]: ${message}`);
  emit(runId, { phase: "error", error: { code, message } });
  finishSession();
};

/** 接口返回的 startTime 单位为毫秒，仅接受有限非负数 */
const normalizeStartTime = (value?: number | null): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/** 把接口候选映射为共享候选结构 */
const mapCandidates = (
  songs: { song: MatchedSong; startTime?: number | null }[],
  positionAtResult: (item: { song: MatchedSong; startTime?: number | null }) => number | null,
): RecognitionCandidate[] =>
  songs.map((item) => {
    const startTime = normalizeStartTime(item.startTime);
    return {
      songId: String(item.song.id),
      title: item.song.name,
      artists: (item.song.artists ?? []).map((artist) => artist.name),
      album: item.song.album?.name,
      cover: item.song.album?.picUrl,
      startTime,
      positionAtResult: positionAtResult(item),
    };
  });

/** 渐进式识别状态 */
interface ProgressiveSession {
  token: number;
  runId: string;
  inst: CaptureSessionInstance;
  /** 累计 PCM（8 kHz 单声道） */
  samples: Float32Array;
  /** 已累计样本数 */
  length: number;
  /** 最大可累计样本数 */
  maxSamples: number;
  /** 下一次提交的累计样本边界 */
  nextAttemptAt: number;
  /** 本次识别的 sessionId */
  sessionId: string;
  /** 待执行的匹配尝试；capturedAt 为单调时钟毫秒 */
  pending: { end: number; times: number; capturedAt: number }[];
  /** 当前是否正在执行尝试 */
  draining: boolean;
  /** 已成功完成的尝试数 */
  successfulAttempts: number;
  /** 因静音跳过的尝试数 */
  silentAttempts: number;
  /** 最近一次网络错误 */
  lastError: "network" | null;
  /** 采集是否已结束 */
  ended: boolean;
  /** 是否收到过分块 */
  gotChunk: boolean;
  /** 是否已产出结果或错误 */
  finished: boolean;
  /** 取消当前匹配请求的控制器 */
  abort: AbortController;
}

/**
 * 创建渐进式识别状态
 * @param token - 会话令牌
 * @param runId - 本轮识别标识
 * @param inst - 原生采集实例
 * @param durationMs - 最大采集时长
 */
const createProgressiveSession = (
  token: number,
  runId: string,
  inst: CaptureSessionInstance,
  durationMs: number,
): ProgressiveSession => ({
  token,
  runId,
  inst,
  samples: new Float32Array((durationMs / 1000) * 8000),
  length: 0,
  maxSamples: (durationMs / 1000) * 8000,
  nextAttemptAt: ATTEMPT_SAMPLES,
  sessionId: randomBytes(8).toString("hex"),
  pending: [],
  draining: false,
  successfulAttempts: 0,
  silentAttempts: 0,
  lastError: null,
  ended: false,
  gotChunk: false,
  finished: false,
  abort: new AbortController(),
});

/**
 * 把原生 chunk 事件里的 PCM 追加到累计缓冲
 * @param state - 渐进式识别状态
 * @param data - 8 kHz f32 LE 原始字节
 */
const appendPcm = (state: ProgressiveSession, data: Buffer): void => {
  const pcm = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
  const remaining = state.maxSamples - state.length;
  if (remaining <= 0) return;
  const count = Math.min(pcm.length, remaining);
  state.samples.set(pcm.subarray(0, count), state.length);
  state.length += count;
};

/**
 * 按累计样本数安排 3/6/9/12/15 秒的匹配尝试
 * @param state - 渐进式识别状态
 * @param arrivedAt - 触发本次调度的分块到达时间（单调时钟毫秒）
 */
const scheduleAttempts = (state: ProgressiveSession, arrivedAt: number): void => {
  while (state.nextAttemptAt <= state.length && state.nextAttemptAt <= state.maxSamples) {
    const end = state.nextAttemptAt;
    state.pending.push({
      end,
      times: end / ATTEMPT_SAMPLES,
      // 分块可能越过边界若干样本，按样本数回推边界被采集到的时刻
      capturedAt: arrivedAt - Math.round((state.length - end) / 8),
    });
    state.nextAttemptAt += ATTEMPT_SAMPLES;
  }
  void drainAttempts(state);
};

/**
 * 执行一次累计片段匹配
 * @param state - 渐进式识别状态
 * @param attempt - 累计样本边界与尝试次数
 */
const runAttempt = async (
  state: ProgressiveSession,
  attempt: { end: number; times: number; capturedAt: number },
): Promise<void> => {
  if (state.token !== sessionToken || state.finished) return;
  const pcm = normalizeLevel(state.samples.slice(0, attempt.end));
  if (rms(pcm) < SILENCE_RMS_THRESHOLD) {
    state.silentAttempts++;
    return;
  }
  emit(state.runId, { phase: "fingerprinting" });
  let fingerprint: Awaited<ReturnType<typeof fingerprintPcm>>;
  try {
    fingerprint = await fingerprintPcm(pcm);
  } catch (error) {
    if (state.token !== sessionToken || state.finished) return;
    state.finished = true;
    emitError(state.runId, "unknown", error instanceof Error ? error.message : String(error));
    return;
  }
  if (state.token !== sessionToken || state.finished) return;
  if (!fingerprint.ok) {
    state.finished = true;
    emitError(
      state.runId,
      fingerprint.error === "afp-unavailable" ? "afp-unavailable" : "unknown",
      fingerprint.error,
    );
    return;
  }
  emit(state.runId, { phase: "matching" });
  let match: Awaited<ReturnType<typeof matchAudio>>;
  try {
    match = await matchAudio(
      fingerprint.fingerprint,
      attempt.end / 8000,
      attempt.times,
      state.sessionId,
      state.abort.signal,
    );
  } catch (error) {
    if (state.token !== sessionToken || state.finished || state.abort.signal.aborted) return;
    recognitionLog.warn("音频匹配请求异常:", error);
    state.lastError = "network";
    return;
  }
  if (state.token !== sessionToken || state.finished || state.abort.signal.aborted) return;
  if (!match.ok) {
    // 信号仍有效时收到 aborted 视为异常失败，避免最终被误判为静音
    state.lastError = "network";
    return;
  }
  state.lastError = null;
  state.successfulAttempts++;
  if (match.songs.length === 0) return;

  // 以分块到达时刻锚定片段末尾，排除采集设备启动耗时；结果返回前歌曲仍在播放，需补上匹配期间的进度
  const clipEndMs = Math.round(attempt.end / 8);
  const elapsedSinceClipEnd = Math.max(0, performance.now() - attempt.capturedAt);
  const candidates = mapCandidates(match.songs, (item) => {
    const startTime = normalizeStartTime(item.startTime);
    return startTime === null ? null : startTime + clipEndMs + elapsedSinceClipEnd;
  });
  state.finished = true;
  recognitionLog.info(`识别完成，候选 ${candidates.length} 个，累计 ${attempt.end / 8000} 秒`);
  emit(state.runId, { phase: "done", candidates });
  finishSession();
};

/**
 * 串行执行待处理的匹配尝试
 * @param state - 渐进式识别状态
 */
const drainAttempts = async (state: ProgressiveSession): Promise<void> => {
  if (state.draining) return;
  state.draining = true;
  try {
    while (state.pending.length > 0 && !state.finished && state.token === sessionToken) {
      const attempt = state.pending.shift();
      if (!attempt) break;
      await runAttempt(state, attempt);
    }
  } catch (error) {
    if (state.token === sessionToken && !state.finished) {
      state.finished = true;
      emitError(state.runId, "unknown", error instanceof Error ? error.message : String(error));
    }
  } finally {
    state.draining = false;
  }
  if (state.ended && !state.finished && state.token === sessionToken) {
    finalizeProgressive(state);
  }
};

/**
 * 采集结束后收敛结果：有过成功尝试但无候选即为空结果，否则按最后的失败原因报错
 * @param state - 渐进式识别状态
 */
const finalizeProgressive = (state: ProgressiveSession): void => {
  if (state.finished) return;
  state.finished = true;
  if (state.successfulAttempts > 0) {
    recognitionLog.info("识别完成，没有匹配到歌曲");
    emit(state.runId, { phase: "done", candidates: [] });
    finishSession();
    return;
  }
  if (state.lastError === "network") {
    emitError(state.runId, "network", "音频匹配服务不可用");
    return;
  }
  emitError(state.runId, "silent-input", "没有采集到有效声音，请检查音频输出");
};

/**
 * 处理原生渐进式采集事件
 * @param state - 渐进式识别状态
 * @param event - 原生事件
 */
const handleProgressiveEvent = (state: ProgressiveSession, event: JsCaptureEvent): void => {
  if (state.finished || state.token !== sessionToken) return;
  switch (event.eventType) {
    case "level":
      emit(state.runId, { phase: "capturing", level: event.level ?? 0 });
      return;
    case "chunk":
      if (event.data) {
        state.gotChunk = true;
        appendPcm(state, event.data);
        scheduleAttempts(state, performance.now());
      }
      return;
    case "error":
      state.finished = true;
      emitError(state.runId, mapErrorCode(event.errorCode), event.error ?? "未知采集错误");
      return;
    case "done":
      state.ended = true;
      if (event.data) {
        const doneSamples = Math.floor(event.data.length / 4);
        if (!state.gotChunk) {
          appendPcm(state, event.data);
          scheduleAttempts(state, performance.now());
        } else if (doneSamples > state.length) {
          // 分块模式下 done 携带完整录音，只追加分块尚未覆盖的尾部样本
          appendPcm(state, event.data.subarray(state.length * 4));
          scheduleAttempts(state, performance.now());
        }
      }
      if (!state.draining) finalizeProgressive(state);
      return;
    default:
      return;
  }
};

/**
 * 开始一次识别
 * @param config - 采集来源与时长
 */
export const startRecognition = async (config: RecognitionConfig): Promise<void> => {
  cancelRecognition();
  const token = sessionToken;
  const runId = normalizeRunId(config.runId);
  currentRunId = runId;
  const mod = getAudioCapture();
  if (!mod || !mod.AudioCaptureSession) {
    emitError(runId, "unsupported", "当前环境不支持本机采集");
    return;
  }
  const inst = new mod.AudioCaptureSession();
  if (!inst.isSupported()) {
    emitError(runId, "unsupported", "当前平台不支持本机采集");
    return;
  }
  if (!isAfpAvailable()) {
    emitError(runId, "afp-unavailable", "音频指纹库不可用");
    return;
  }

  try {
    if (process.platform === "darwin" && config.source === "microphone") {
      const granted = await systemPreferences.askForMediaAccess("microphone");
      if (token !== sessionToken) return;
      if (!granted) {
        emitError(runId, "permission-denied", "缺少麦克风权限");
        return;
      }
    }
    wasPlaying = getPlayer().getStatus().state === "playing";
    if (wasPlaying) getPlayer().pause();
    const durationMs = Math.min(
      MAX_DURATION_MS,
      Math.max(ATTEMPT_DURATION_SECONDS * 1000, Math.round(config.durationMs)),
    );
    const state = createProgressiveSession(token, runId, inst, durationMs);
    activeSession = inst;
    activeProgressive = state;
    emit(runId, { phase: "capturing" });
    inst.start(
      {
        source: config.source,
        durationMs,
        chunkMs: ATTEMPT_DURATION_SECONDS * 1000,
      },
      (event: JsCaptureEvent) => {
        if (token === sessionToken) handleProgressiveEvent(state, event);
      },
    );
  } catch (error) {
    if (token === sessionToken) {
      emitError(runId, "capture-failed", error instanceof Error ? error.message : String(error));
    }
  }
};

/**
 * 渲染进程麦克风路径：接收 AudioWorklet 采集的 8 kHz PCM 后执行识别
 * @param pcm - 8 kHz 单声道样本
 * @param runId - 本轮识别标识
 */
export const submitPcm = (pcm: Float32Array, runId: string): void => {
  const normalizedRunId = normalizeRunId(runId);
  if (endedRunIds.has(normalizedRunId)) {
    recognitionLog.warn(`忽略已结束轮次的 PCM 提交: ${normalizedRunId}`);
    return;
  }
  if (currentRunId !== null && currentRunId !== normalizedRunId) {
    recognitionLog.warn(`忽略过期轮次的 PCM 提交: ${normalizedRunId}`);
    return;
  }
  currentRunId = normalizedRunId;
  if (!(pcm instanceof Float32Array) || pcm.length === 0) {
    emitError(normalizedRunId, "capture-failed", "渲染进程提交了无效的 PCM");
    return;
  }
  if (!isAfpAvailable()) {
    emitError(normalizedRunId, "afp-unavailable", "音频指纹库不可用");
    return;
  }
  activePcmMatch?.abort();
  const abort = new AbortController();
  activePcmMatch = abort;
  sessionToken++;
  emit(normalizedRunId, { phase: "capturing" });
  // 渲染进程在采集结束后立即提交，以接收时刻近似整段 PCM 的采集结束时刻
  void recognizePcm(pcm, sessionToken, performance.now(), normalizedRunId, abort);
};

/**
 * 识别一段 8 kHz 单声道 PCM：按 3 秒窗口 / 1 秒步长滑动，顺序匹配，首个有候选的窗口即停止
 * 供渲染进程麦克风提交使用
 * @param pcm - 8 kHz 单声道样本
 * @param token - 会话令牌
 * @param capturedAt - 整段 PCM 末尾被采集到的单调时钟时间（毫秒）
 * @param runId - 本轮识别标识
 * @param abort - 取消匹配请求的控制器
 */
const recognizePcm = async (
  pcm: Float32Array,
  token: number,
  capturedAt: number,
  runId: string,
  abort: AbortController,
): Promise<void> => {
  try {
    await runRecognizePcm(pcm, token, capturedAt, runId, abort.signal);
  } catch (error) {
    if (token === sessionToken && !abort.signal.aborted) {
      emitError(runId, "unknown", error instanceof Error ? error.message : String(error));
    }
  } finally {
    if (activePcmMatch === abort) activePcmMatch = null;
  }
};

/**
 * 识别一段渲染进程提交的 PCM，按 3 秒窗口 / 1 秒步长滑动，
 * 最多均匀选取 5 个窗口顺序匹配，首个有候选的窗口即停止
 * @param pcm - 8 kHz 单声道样本
 * @param token - 会话令牌
 * @param capturedAt - 整段 PCM 末尾被采集到的单调时钟时间（毫秒）
 * @param runId - 本轮识别标识
 * @param signal - 取消匹配请求的信号
 */
const runRecognizePcm = async (
  pcm: Float32Array,
  token: number,
  capturedAt: number,
  runId: string,
  signal: AbortSignal,
): Promise<void> => {
  const normalized = normalizeLevel(pcm);
  if (rms(normalized) < SILENCE_RMS_THRESHOLD) {
    emitError(runId, "silent-input", "没有采集到声音，请检查音频输出");
    return;
  }
  emit(runId, { phase: "fingerprinting" });
  const rawWindows: Array<{ start: number; pcm: Float32Array; length: number }> = [];
  for (let start = 0; start + WINDOW_SAMPLES <= normalized.length; start += STEP_SAMPLES) {
    rawWindows.push({
      start,
      pcm: normalized.subarray(start, start + WINDOW_SAMPLES),
      length: WINDOW_SAMPLES,
    });
  }
  let windows = rawWindows;
  if (rawWindows.length > MAX_PCM_MATCH_ATTEMPTS) {
    // 长录音均匀抽窗覆盖整段时长，使请求次数与 times 预算保持一致
    windows = [];
    for (let i = 0; i < MAX_PCM_MATCH_ATTEMPTS; i++) {
      const index = Math.floor((i * (rawWindows.length - 1)) / (MAX_PCM_MATCH_ATTEMPTS - 1));
      windows.push(rawWindows[index]!);
    }
  }
  if (windows.length === 0) {
    // shazam_v2 按 3 秒帧校验指纹，不足一窗时补零后提交，位置仍按真实有效采样长度计算
    const padded = new Float32Array(WINDOW_SAMPLES);
    padded.set(normalized);
    windows.push({ start: 0, pcm: padded, length: normalized.length });
  }
  const sessionId = randomBytes(8).toString("hex");
  let candidates: RecognitionCandidate[] = [];
  for (const [index, window] of windows.entries()) {
    if (token !== sessionToken || signal.aborted) return;
    let fingerprint: Awaited<ReturnType<typeof fingerprintPcm>>;
    try {
      fingerprint = await fingerprintPcm(window.pcm);
    } catch (error) {
      if (token !== sessionToken || signal.aborted) return;
      emitError(runId, "unknown", error instanceof Error ? error.message : String(error));
      return;
    }
    if (token !== sessionToken || signal.aborted) return;
    if (!fingerprint.ok) {
      emitError(
        runId,
        fingerprint.error === "afp-unavailable" ? "afp-unavailable" : "unknown",
        fingerprint.error,
      );
      return;
    }
    emit(runId, { phase: "matching" });
    let match: Awaited<ReturnType<typeof matchAudio>>;
    try {
      match = await matchAudio(
        fingerprint.fingerprint,
        window.pcm.length / 8000,
        index + 1,
        sessionId,
        signal,
      );
    } catch (error) {
      if (token !== sessionToken || signal.aborted) return;
      recognitionLog.warn("音频匹配请求异常:", error);
      emitError(runId, "network", "音频匹配服务不可用");
      return;
    }
    if (token !== sessionToken || signal.aborted) return;
    if (!match.ok) {
      emitError(runId, "network", "音频匹配服务不可用");
      return;
    }
    if (match.songs.length === 0) continue;
    // 结果返回时歌曲仍在播放：以窗口末尾的采集时刻为锚点补上之后的进度
    const windowEndSample = window.start + window.length;
    const windowEndAt = capturedAt - Math.round((pcm.length - windowEndSample) / 8);
    const elapsedSinceWindowEnd = Math.max(0, performance.now() - windowEndAt);
    candidates = mapCandidates(match.songs, (item) => {
      const startTime = normalizeStartTime(item.startTime);
      return startTime === null ? null : startTime + window.length / 8 + elapsedSinceWindowEnd;
    });
    break;
  }
  recognitionLog.info(`识别完成，候选 ${candidates.length} 个`);
  emit(runId, { phase: "done", candidates });
  finishSession();
};

/**
 * 取消当前识别
 * @param runId - 可选轮次标识；与当前轮次不一致的迟到取消会被记为已结束并忽略
 */
export const cancelRecognition = (runId?: string): void => {
  const normalizedRunId = typeof runId === "string" && runId.trim() ? normalizeRunId(runId) : null;
  if (normalizedRunId && currentRunId !== null && currentRunId !== normalizedRunId) {
    // 记录旧轮次已取消，防止当前轮次结束后其迟到 PCM 重新启动匹配
    rememberEndedRunId(normalizedRunId);
    return;
  }
  if (normalizedRunId) rememberEndedRunId(normalizedRunId);
  sessionToken++;
  if (activeProgressive) activeProgressive.finished = true;
  finishSession();
};

/**
 * 当前平台是否支持听歌识曲
 */
export const isRecognitionSupported = (): boolean => {
  const mod = getAudioCapture();
  if (!mod || !mod.AudioCaptureSession) return false;
  return new mod.AudioCaptureSession().isSupported();
};
