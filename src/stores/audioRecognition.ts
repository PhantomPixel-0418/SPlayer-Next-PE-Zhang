import type { Track } from "@shared/types/player";
import type {
  RecognitionCandidate,
  RecognitionErrorCode,
  RecognitionEvent,
} from "@shared/types/recognition";
import type { AudioRecognitionMatch } from "@/apis/audio-recognition/netease";
import { songsByIds } from "@/apis/song/netease";

export type AudioRecognitionPhase =
  "idle" | "requesting" | "recording" | "matching" | "success" | "empty" | "error";

export type AudioRecognitionFailure =
  "" | "unsupported" | "permission" | "noAudio" | "capture" | "fingerprint" | "network";

const MAX_DURATION_SECONDS = 16;

/** 带实时歌词时间锚点的听歌识曲候选 */
export interface AudioRecognitionResult extends AudioRecognitionMatch {
  /** 收到识曲结果时，候选歌曲推算到的播放位置（毫秒） */
  positionAtResult: number | null;
  /** 收到结果的本地时间戳，用于继续推进歌词 */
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
  const isActive = computed(() => ["requesting", "recording", "matching"].includes(phase.value));

  let runToken = 0;
  let startedAt: number | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | undefined;

  /** 释放一轮识别持有的计时器 */
  const releaseCapture = (): void => {
    if (elapsedTimer) clearInterval(elapsedTimer);
    elapsedTimer = undefined;
    startedAt = null;
  };

  /** 将当前轮次结束为本地错误 */
  const fail = (token: number, kind: AudioRecognitionFailure, reason?: unknown): void => {
    if (token !== runToken) return;
    releaseCapture();
    phase.value = "error";
    failure.value = kind;
    error.value = reason instanceof Error ? reason.message : reason ? String(reason) : "";
  };

  /** 用候选补全曲目详情并写入结果 */
  const completeResults = async (
    candidates: RecognitionCandidate[],
    token: number,
  ): Promise<void> => {
    const resultTimestamp = Date.now();
    let tracks: Track[] = [];
    try {
      tracks = await songsByIds(candidates.map((candidate) => candidate.songId));
    } catch {
      // 识曲响应已包含基础歌曲信息，详情补全失败不阻塞结果展示
    }
    if (token !== runToken) return;
    const detailById = new Map(tracks.map((track) => [track.id, track]));
    results.value = candidates.map((candidate) => ({
      track: detailById.get(candidate.songId) ?? candidateToTrack(candidate),
      startTime: candidate.startTime ?? null,
      positionAtResult: candidate.positionAtResult ?? null,
      resultTimestamp,
    }));
    phase.value = "success";
  };

  /** 处理主进程识别事件 */
  const handleEvent = (event: RecognitionEvent): void => {
    if (event.phase === "capturing") {
      if (startedAt === null) {
        startedAt = performance.now();
        elapsedTimer = setInterval(() => {
          if (startedAt === null) return;
          elapsedMs.value = Math.min(MAX_DURATION_SECONDS * 1000, performance.now() - startedAt);
        }, 100);
      }
      if (phase.value === "requesting") phase.value = "recording";
      return;
    }
    if (event.phase === "done") {
      const token = runToken;
      releaseCapture();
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
      const token = runToken;
      releaseCapture();
      phase.value = "error";
      failure.value = event.error ? FAILURE_BY_CODE[event.error.code] : "capture";
      error.value = event.error?.message ?? "";
      if (token !== runToken) return;
    }
  };

  window.api.recognition.onEvent(handleEvent);

  /** 停止当前识别 */
  const stop = (): void => {
    runToken += 1;
    releaseCapture();
    void window.api.recognition.cancel();
    phase.value = "idle";
    failure.value = "";
    error.value = "";
    elapsedMs.value = 0;
  };

  /** 开始一轮最长 16 秒的系统回放识别 */
  const start = async (): Promise<void> => {
    if (isActive.value) return;
    runToken += 1;
    const token = runToken;
    releaseCapture();
    phase.value = "requesting";
    failure.value = "";
    error.value = "";
    elapsedMs.value = 0;
    results.value = [];

    try {
      const supported = await window.api.recognition.isSupported();
      if (token !== runToken) return;
      if (!supported) {
        fail(token, "unsupported");
        return;
      }
      await window.api.recognition.start({
        source: "system",
        durationMs: MAX_DURATION_SECONDS * 1000,
      });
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
    isActive,
    start,
    stop,
  };
});
