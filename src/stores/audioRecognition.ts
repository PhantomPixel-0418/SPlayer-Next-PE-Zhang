import type { Track } from "@shared/types/player";
import type {
  RecognitionCandidate,
  RecognitionErrorCode,
  RecognitionEvent,
  RecognitionSource,
} from "@shared/types/recognition";
import { songsByIds } from "@/apis/song/netease";
import {
  captureMicrophone,
  waitCapture,
  type MicrophoneCaptureHandle,
} from "@/services/recognition/microphoneCapture";
import * as player from "@/core/player";
import { useStatusStore } from "@/stores/status";

export type AudioRecognitionPhase =
  "idle" | "requesting" | "recording" | "matching" | "success" | "empty" | "error";

export type AudioRecognitionFailure =
  "" | "unsupported" | "permission" | "noAudio" | "capture" | "fingerprint" | "network";

const MAX_DURATION_SECONDS = 16;

/** 听歌识曲候选及其在歌曲中的匹配位置 */
export interface AudioRecognitionMatch {
  track: Track;
  /** 录音片段起点在候选歌曲中的位置（毫秒） */
  startTime: number | null;
}

/** 带实时歌词时间锚点的听歌识曲候选 */
export interface AudioRecognitionResult extends AudioRecognitionMatch {
  /** 收到识曲结果时，候选歌曲推算到的播放位置（毫秒） */
  positionAtResult: number | null;
  /** 收到结果时的单调时钟读数（performance.now，毫秒），用于继续推进歌词且不受系统时钟调整影响 */
  resultTimestamp: number;
}

/** 主进程错误码到页面文案键的映射 */
const FAILURE_BY_CODE: Record<RecognitionErrorCode, AudioRecognitionFailure> = {
  unsupported: "unsupported",
  "no-device": "noAudio",
  "permission-denied": "permission",
  "capture-failed": "capture",
  "silent-input": "noAudio",
  network: "network",
  "afp-unavailable": "fingerprint",
  unknown: "capture",
};

/** 把识别候选补全为可播放曲目，详情失败时用候选信息兜底 */
const candidateToTrack = (candidate: RecognitionCandidate): Track => ({
  id: candidate.songId,
  source: "netease",
  title: candidate.title,
  artists: candidate.artists.map((name) => ({ name })),
  album: candidate.album ? { name: candidate.album, cover: candidate.cover } : undefined,
  duration: 0,
  cover: candidate.cover,
  coverOriginal: candidate.cover,
});

/** 听歌识曲状态与主进程音频采集生命周期 */
export const useAudioRecognitionStore = defineStore("audioRecognition", () => {
  const phase = ref<AudioRecognitionPhase>("idle");
  const failure = ref<AudioRecognitionFailure>("");
  const error = ref("");
  const elapsedMs = ref(0);
  const results = shallowRef<AudioRecognitionResult[]>([]);
  const source = ref<RecognitionSource>("system");
  const isActive = computed(() => ["requesting", "recording", "matching"].includes(phase.value));

  let runToken = 0;
  /** 当前识别轮次标识，用于过滤主进程迟到的过期事件 */
  let activeRunId: string | null = null;
  let startedAt: number | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | undefined;
  /** 渲染进程麦克风采集的取消句柄 */
  let micAbort: AbortController | null = null;
  /** 渲染进程麦克风采集暂停播放后是否需要恢复 */
  let micResume = false;

  /** 启动或复用本轮进度计时器 */
  const startTimer = (): void => {
    if (startedAt !== null) return;
    startedAt = performance.now();
    elapsedTimer = setInterval(() => {
      if (startedAt === null) return;
      elapsedMs.value = Math.min(MAX_DURATION_SECONDS * 1000, performance.now() - startedAt);
    }, 100);
  };

  /** 释放一轮识别持有的计时器 */
  const releaseCapture = (): void => {
    if (elapsedTimer) clearInterval(elapsedTimer);
    elapsedTimer = undefined;
    startedAt = null;
  };

  /** 恢复渲染进程麦克风路径暂停的播放 */
  const resumeMicPlayback = (): void => {
    if (!micResume) return;
    micResume = false;
    void player.play();
  };

  /** 将麦克风采集异常映射为页面文案键 */
  const mapMicFailure = (reason: unknown): AudioRecognitionFailure => {
    if (reason instanceof DOMException) {
      if (reason.name === "NotAllowedError" || reason.name === "PermissionDeniedError") {
        return "permission";
      }
      if (reason.name === "NotFoundError" || reason.name === "DevicesNotFoundError") {
        return "noAudio";
      }
    }
    return "capture";
  };

  /** 将当前轮次结束为本地错误 */
  const fail = (token: number, kind: AudioRecognitionFailure, reason?: unknown): void => {
    if (token !== runToken) return;
    releaseCapture();
    activeRunId = null;
    phase.value = "error";
    failure.value = kind;
    error.value = reason instanceof Error ? reason.message : reason ? String(reason) : "";
  };

  /** 用候选补全曲目详情并写入结果 */
  const completeResults = async (
    candidates: RecognitionCandidate[],
    token: number,
  ): Promise<void> => {
    const resultTimestamp = performance.now();
    // 同一歌曲可能在候选列表重复出现，按 songId 去重并保留首个候选，避免结果列表 key 重复
    const seen = new Set<string>();
    const uniqueCandidates = candidates.filter((candidate) => {
      if (seen.has(candidate.songId)) return false;
      seen.add(candidate.songId);
      return true;
    });
    let tracks: Track[] = [];
    try {
      tracks = await songsByIds(uniqueCandidates.map((candidate) => candidate.songId));
    } catch {
      // 识曲响应已包含基础歌曲信息，详情补全失败不阻塞结果展示
    }
    if (token !== runToken) return;
    const detailById = new Map(tracks.map((track) => [track.id, track]));
    results.value = uniqueCandidates.map((candidate) => ({
      track: detailById.get(candidate.songId) ?? candidateToTrack(candidate),
      startTime: candidate.startTime ?? null,
      positionAtResult: candidate.positionAtResult ?? null,
      resultTimestamp,
    }));
    phase.value = "success";
  };

  /**
   * 原生采集不可用时，在渲染进程采集麦克风 PCM 后交给主进程识别
   * @param token - 本轮识别令牌
   * @param runId - 本轮识别标识
   */
  const captureInRenderer = async (token: number, runId: string): Promise<void> => {
    const controller = new AbortController();
    micAbort = controller;
    const signal = controller.signal;
    let handle: MicrophoneCaptureHandle | undefined;
    micResume = false;
    if (useStatusStore().isPlaying) {
      void player.pause();
      micResume = true;
    }
    try {
      handle = await captureMicrophone(undefined, signal);
      if (token !== runToken || signal.aborted) return;
      startTimer();
      phase.value = "recording";
      await waitCapture(MAX_DURATION_SECONDS * 1000, signal);
      if (token !== runToken || signal.aborted) return;
      const pcm = await handle.stop();
      if (token !== runToken || signal.aborted) return;
      // 采集已结束，进入匹配阶段并保留 activeRunId 以接收结果或取消
      releaseCapture();
      phase.value = "matching";
      await window.api.recognition.submitPcm(pcm, runId);
    } catch (reason) {
      if (token !== runToken || signal.aborted) return;
      resumeMicPlayback();
      fail(token, mapMicFailure(reason), reason);
    } finally {
      handle?.close();
      // 快速重启时旧轮次的清理不能清掉新轮次的控制器
      if (micAbort === controller) micAbort = null;
    }
  };

  /** 处理主进程识别事件 */
  const handleEvent = (event: RecognitionEvent): void => {
    if (!activeRunId || event.runId !== activeRunId) return;
    const token = runToken;
    if (event.phase === "capturing") {
      startTimer();
      if (phase.value === "requesting") phase.value = "recording";
      return;
    }
    if (event.phase === "done") {
      activeRunId = null;
      releaseCapture();
      resumeMicPlayback();
      const candidates = event.candidates ?? [];
      if (candidates.length === 0) {
        phase.value = "empty";
        return;
      }
      phase.value = "matching";
      void completeResults(candidates, token);
      return;
    }
    if (event.phase === "error") {
      activeRunId = null;
      releaseCapture();
      resumeMicPlayback();
      phase.value = "error";
      failure.value = event.error ? FAILURE_BY_CODE[event.error.code] : "capture";
      error.value = event.error?.message ?? "";
    }
  };

  window.api.recognition.onEvent(handleEvent);
  // 原生采集不可用时默认使用麦克风路径
  void window.api.recognition
    .isSupported()
    .then((value) => {
      if (!value && source.value === "system") source.value = "microphone";
    })
    .catch(() => {
      if (source.value === "system") source.value = "microphone";
    });

  /** 停止当前识别 */
  const stop = (): void => {
    runToken += 1;
    const runId = activeRunId;
    activeRunId = null;
    releaseCapture();
    const controller = micAbort;
    micAbort = null;
    controller?.abort();
    resumeMicPlayback();
    void window.api.recognition.cancel(runId ?? undefined);
    phase.value = "idle";
    failure.value = "";
    error.value = "";
    elapsedMs.value = 0;
  };

  /**
   * 开始一轮最长 16 秒的识别
   * @param input - 采集来源，缺省沿用当前选择
   */
  const start = async (input: RecognitionSource = source.value): Promise<void> => {
    if (isActive.value) return;
    source.value = input;
    runToken += 1;
    const token = runToken;
    const runId = crypto.randomUUID();
    activeRunId = runId;
    releaseCapture();
    phase.value = "requesting";
    failure.value = "";
    error.value = "";
    elapsedMs.value = 0;
    results.value = [];

    try {
      const supported = await window.api.recognition.isSupported();
      if (token !== runToken) return;
      if (supported) {
        await window.api.recognition.start({
          runId,
          source: input,
          durationMs: MAX_DURATION_SECONDS * 1000,
        });
        return;
      }
      if (input === "microphone") {
        await captureInRenderer(token, runId);
        return;
      }
      fail(token, "unsupported");
    } catch (reason) {
      fail(token, "capture", reason);
    }
  };

  return {
    phase,
    failure,
    error,
    elapsedMs,
    results,
    source,
    isActive,
    start,
    stop,
  };
});
