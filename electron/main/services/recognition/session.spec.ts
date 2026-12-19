import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsCaptureEvent } from "@splayer/audio-capture";
import type { RecognitionEvent } from "@shared/types/recognition";
import { cancelRecognition, startRecognition, submitPcm } from "./session";

const mocks = vi.hoisted(() => ({
  now: vi.fn<() => number>(() => 0),
  permission: vi.fn<() => Promise<boolean>>(),
  start: vi.fn<(config: unknown, callback: (event: JsCaptureEvent) => void) => void>(),
  cancel: vi.fn(),
  pause: vi.fn(),
  play: vi.fn(async () => {}),
  broadcast: vi.fn(),
  fingerprintPcm: vi.fn<
    (pcm: Float32Array) => Promise<{ ok: true; fingerprint: string } | { ok: false; error: string }>
  >(async () => ({ ok: true, fingerprint: "fp" })),
  matchAudio: vi.fn<
    (
      fingerprint: string,
      durationSec: number,
      times: number,
      sessionId: string,
      signal?: AbortSignal,
    ) => Promise<
      | {
          ok: true;
          songs: {
            song: { id: number; name: string; artists: { name: string }[] };
            startTime?: number;
          }[];
        }
      | { ok: false; code: "network" | "aborted" }
    >
  >(),
}));
vi.mock("node:perf_hooks", () => ({ performance: { now: mocks.now } }));
vi.mock("electron", () => ({ systemPreferences: { askForMediaAccess: mocks.permission } }));
vi.mock("@main/utils/nativeLoader", () => ({
  loadNativeModule: () => ({
    AudioCaptureSession: class {
      isSupported = () => true;
      start = mocks.start;
      cancel = mocks.cancel;
    },
  }),
}));
vi.mock("@main/utils/logger", () => ({
  recognitionLog: { warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@main/utils/broadcast", () => ({ broadcast: mocks.broadcast }));
vi.mock("@main/services/engine", () => ({
  getPlayer: () => ({
    getStatus: () => ({ state: "playing" }),
    pause: mocks.pause,
    play: mocks.play,
  }),
}));
vi.mock("./fingerprint", () => ({
  isAfpAvailable: () => true,
  fingerprintPcm: mocks.fingerprintPcm,
}));
vi.mock("./match", () => ({ matchAudio: mocks.matchAudio }));

const microphone = { runId: "mic-run", source: "microphone", durationMs: 8000 } as const;
const system = { runId: "sys-run", source: "system", durationMs: 8000 } as const;

/** 生成指定样本数的非静音 8 kHz PCM 分块 */
const pcmChunk = (samples: number): Buffer =>
  Buffer.from(new Float32Array(samples).fill(0.1).buffer);

/** 冲掉指纹与匹配的异步微任务 */
const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** 取出广播的 done 事件 */
const doneEvent = (): RecognitionEvent => {
  const call = mocks.broadcast.mock.calls.find(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  return call![1] as RecognitionEvent;
};

beforeEach(() => {
  mocks.now.mockReset().mockReturnValue(0);
  vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
});
afterEach(() => {
  cancelRecognition();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("拒绝麦克风授权时保留播放并报告权限错误", async () => {
  mocks.permission.mockResolvedValueOnce(false);
  await startRecognition(microphone);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.pause).not.toHaveBeenCalled();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: microphone.runId,
      phase: "error",
      error: expect.objectContaining({ code: "permission-denied" }),
    },
    false,
  );
});

it("等待麦克风授权时切换为系统声音，迟到的授权不会打开麦克风", async () => {
  const permission = Promise.withResolvers<boolean>();
  mocks.permission.mockReturnValueOnce(permission.promise);
  const pending = startRecognition(microphone);
  await startRecognition(system);
  permission.resolve(true);
  await pending;
  expect(mocks.permission).toHaveBeenCalledExactlyOnceWith("microphone");
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    { source: system.source, durationMs: system.durationMs, chunkMs: 3000 },
    expect.any(Function),
  );
});

it("上次采集的结束或错误回调不会结束新会话", async () => {
  await startRecognition(system);
  const oldEvent = mocks.start.mock.calls[0]![1];
  mocks.permission.mockResolvedValueOnce(true);
  await startRecognition(microphone);
  mocks.broadcast.mockClear();
  mocks.play.mockClear();
  oldEvent({ eventType: "error", errorCode: "no-device" });
  oldEvent({ eventType: "done" });
  expect(mocks.broadcast).not.toHaveBeenCalled();
  expect(mocks.play).not.toHaveBeenCalled();
});

it("识别位置以分块到达时刻锚定，不计入采集设备启动耗时", async () => {
  mocks.matchAudio.mockResolvedValueOnce({
    ok: true,
    songs: [{ song: { id: 7, name: "歌曲", artists: [{ name: "歌手" }] }, startTime: 50_000 }],
  });
  mocks.now.mockReturnValue(10_000);
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  // 采集设备启动耗时 300ms 后才收到第一个 3 秒分块
  mocks.now.mockReturnValue(10_000 + 300 + 3000);
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(doneEvent().candidates?.[0]?.positionAtResult).toBe(50_000 + 3000);
});

it("匹配期间歌曲继续播放的进度计入识别位置，并修正分块越过边界的偏移", async () => {
  const pendingMatch = Promise.withResolvers<Awaited<ReturnType<typeof mocks.matchAudio>>>();
  mocks.matchAudio.mockReturnValueOnce(pendingMatch.promise);
  mocks.now.mockReturnValue(20_000);
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  // 分块越过 3 秒边界 20ms 后才到达
  const arrivedAt = 20_000 + 300 + 3000;
  mocks.now.mockReturnValue(arrivedAt);
  onEvent({ eventType: "chunk", data: pcmChunk(24_000 + 160) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledOnce();
  // 匹配耗时 500ms 后返回
  mocks.now.mockReturnValue(arrivedAt + 500);
  pendingMatch.resolve({
    ok: true,
    songs: [{ song: { id: 8, name: "歌曲", artists: [] }, startTime: 40_000 }],
  });
  await flushMicrotasks();
  expect(doneEvent().candidates?.[0]?.positionAtResult).toBe(40_000 + 3000 + 500 + 20);
  expect(doneEvent().runId).toBe(system.runId);
});

it("匹配期间墙钟前跳不影响推导位置", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
  const pendingMatch = Promise.withResolvers<Awaited<ReturnType<typeof mocks.matchAudio>>>();
  mocks.matchAudio.mockReturnValueOnce(pendingMatch.promise);
  mocks.now.mockReturnValue(5_000);
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  mocks.now.mockReturnValue(8_300);
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledOnce();
  vi.setSystemTime(1_000_000 + 60_000);
  mocks.now.mockReturnValue(8_800);
  pendingMatch.resolve({
    ok: true,
    songs: [{ song: { id: 12, name: "歌曲", artists: [] }, startTime: 50_000 }],
  });
  await flushMicrotasks();
  expect(doneEvent().candidates?.[0]?.positionAtResult).toBe(50_000 + 3000 + 500);
});

it("指纹生成失败时停止原生采集并报告错误", async () => {
  mocks.fingerprintPcm.mockResolvedValueOnce({ ok: false, error: "fingerprint failed" });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.cancel).toHaveBeenCalled();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: system.runId,
      phase: "error",
      error: expect.objectContaining({ message: "fingerprint failed" }),
    },
    false,
  );
});

it("取消识别时中止进行中的匹配请求且忽略迟到结果", async () => {
  const pendingMatch = Promise.withResolvers<Awaited<ReturnType<typeof mocks.matchAudio>>>();
  mocks.matchAudio.mockReturnValueOnce(pendingMatch.promise);
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledOnce();
  const signal = mocks.matchAudio.mock.calls[0]![4];
  expect(signal?.aborted).toBe(false);

  cancelRecognition();
  expect(signal?.aborted).toBe(true);
  pendingMatch.resolve({
    ok: true,
    songs: [{ song: { id: 9, name: "歌曲", artists: [] }, startTime: 10_000 }],
  });
  await flushMicrotasks();
  const doneCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  expect(doneCalls).toHaveLength(0);
});

it("分块模式 done 携带完整录音时只追加尾部样本", async () => {
  mocks.matchAudio.mockResolvedValue({ ok: true, songs: [] });
  await startRecognition({ runId: "long-run", source: "system", durationMs: 16_000 });
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "done", data: pcmChunk(52_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledTimes(2);
  expect(mocks.matchAudio.mock.calls.map((call) => call[1])).toEqual([3, 6]);
});

it("负数 startTime 保留为未知位置", async () => {
  mocks.matchAudio.mockResolvedValueOnce({
    ok: true,
    songs: [{ song: { id: 10, name: "歌曲", artists: [] }, startTime: -1 }],
  });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(doneEvent().candidates?.[0]).toMatchObject({ startTime: null, positionAtResult: null });
});

it("麦克风提交的负数 startTime 也保留为未知位置且事件携带本轮 runId", async () => {
  mocks.matchAudio.mockResolvedValueOnce({
    ok: true,
    songs: [{ song: { id: 11, name: "歌曲", artists: [] }, startTime: -1 }],
  });
  submitPcm(new Float32Array(24_000).fill(0.1), "mic-negative-run");
  await flushMicrotasks();
  expect(doneEvent().runId).toBe("mic-negative-run");
  expect(doneEvent().candidates?.[0]).toMatchObject({ startTime: null, positionAtResult: null });
});

it("过期轮次的取消与 PCM 提交不会中断当前识别", async () => {
  await startRecognition(system);
  cancelRecognition("stale-cancel-run");
  submitPcm(new Float32Array(24_000).fill(0.1), "stale-pcm-run");
  await flushMicrotasks();
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(mocks.matchAudio).not.toHaveBeenCalled();

  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "done" });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledOnce();
  expect(doneEvent().runId).toBe(system.runId);
});

it("取消麦克风轮次后迟到的 PCM 提交被忽略", () => {
  cancelRecognition("cancelled-mic-run");
  mocks.broadcast.mockClear();
  submitPcm(new Float32Array(24_000).fill(0.1), "cancelled-mic-run");
  expect(mocks.matchAudio).not.toHaveBeenCalled();
  expect(mocks.broadcast).not.toHaveBeenCalled();
});

it("启动与取消路径原样保留超长合法 runId", async () => {
  const longRunId = "r".repeat(65);
  await startRecognition({ runId: longRunId, source: "system", durationMs: 8000 });
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    expect.objectContaining({ runId: longRunId, phase: "capturing" }),
    true,
  );
  expect(mocks.broadcast).not.toHaveBeenCalledWith(
    "recognition:event",
    expect.objectContaining({ runId: longRunId.slice(0, 64) }),
    expect.anything(),
  );

  cancelRecognition(longRunId.slice(0, 64));
  expect(mocks.cancel).not.toHaveBeenCalled();
  cancelRecognition(longRunId);
  expect(mocks.cancel).toHaveBeenCalled();
});

it("PCM 提交路径原样保留超长合法 runId", async () => {
  const longRunId = "p".repeat(65);
  mocks.matchAudio.mockResolvedValueOnce({ ok: true, songs: [] });
  submitPcm(new Float32Array(24_000).fill(0.1), longRunId);
  await flushMicrotasks();
  expect(doneEvent().runId).toBe(longRunId);
  expect(mocks.broadcast).not.toHaveBeenCalledWith(
    "recognition:event",
    expect.objectContaining({ runId: longRunId.slice(0, 64) }),
    expect.anything(),
  );
});

it("较短片段成功但后续片段网络失败时终态报告网络错误", async () => {
  mocks.matchAudio
    .mockResolvedValueOnce({ ok: true, songs: [] })
    .mockResolvedValueOnce({ ok: false, code: "network" });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledTimes(2);

  onEvent({ eventType: "done" });
  await flushMicrotasks();
  const errorCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "error",
  );
  expect(errorCalls).toHaveLength(1);
  expect(errorCalls[0]![1]).toMatchObject({
    runId: system.runId,
    phase: "error",
    error: expect.objectContaining({ code: "network" }),
  });
  const doneCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  expect(doneCalls).toHaveLength(0);
});

it("网络失败后成功返回空结果时按正常无命中处理", async () => {
  mocks.matchAudio
    .mockResolvedValueOnce({ ok: false, code: "network" })
    .mockResolvedValueOnce({ ok: true, songs: [] });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledTimes(2);

  onEvent({ eventType: "done" });
  await flushMicrotasks();
  const errorCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "error",
  );
  expect(errorCalls).toHaveLength(0);
  const doneCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  expect(doneCalls).toHaveLength(1);
  expect(doneCalls[0]![1]).toMatchObject({
    runId: system.runId,
    phase: "done",
    candidates: [],
  });
});

it("所有尝试都网络失败时终态报告网络错误", async () => {
  mocks.matchAudio.mockResolvedValue({ ok: false, code: "network" });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledOnce();

  onEvent({ eventType: "done" });
  await flushMicrotasks();
  const errorCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "error",
  );
  expect(errorCalls).toHaveLength(1);
  expect(errorCalls[0]![1]).toMatchObject({
    runId: system.runId,
    phase: "error",
    error: { code: "network" },
  });
  const doneCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  expect(doneCalls).toHaveLength(0);
});

it("当前轮次进行中收到旧轮次取消会被记录，当前轮次结束后旧 PCM 不会重启匹配", async () => {
  mocks.matchAudio.mockResolvedValue({ ok: true, songs: [] });
  await startRecognition(system);
  cancelRecognition("old-late-run");
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "done" });
  await flushMicrotasks();
  expect(doneEvent().runId).toBe(system.runId);
  const matchCalls = mocks.matchAudio.mock.calls.length;
  mocks.broadcast.mockClear();

  submitPcm(new Float32Array(24_000).fill(0.1), "old-late-run");
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledTimes(matchCalls);
  expect(mocks.broadcast).not.toHaveBeenCalled();
});

it("原生路径指纹 Promise 拒绝时停止采集并报告错误", async () => {
  mocks.fingerprintPcm.mockRejectedValueOnce(new Error("worker crashed"));
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  expect(mocks.cancel).toHaveBeenCalled();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: system.runId,
      phase: "error",
      error: expect.objectContaining({ message: "worker crashed" }),
    },
    false,
  );
});

it("原生路径匹配 Promise 拒绝后终态报告网络错误", async () => {
  mocks.matchAudio.mockRejectedValueOnce(new Error("match crashed"));
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "done" });
  await flushMicrotasks();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: system.runId,
      phase: "error",
      error: expect.objectContaining({ code: "network" }),
    },
    false,
  );
  const doneCalls = mocks.broadcast.mock.calls.filter(
    ([, event]) => (event as RecognitionEvent).phase === "done",
  );
  expect(doneCalls).toHaveLength(0);
});

it("原生路径在信号有效时收到 aborted 结果不会误报静音", async () => {
  mocks.matchAudio.mockResolvedValueOnce({ ok: false, code: "aborted" });
  await startRecognition(system);
  const onEvent = mocks.start.mock.calls[0]![1];
  onEvent({ eventType: "chunk", data: pcmChunk(24_000) });
  await flushMicrotasks();
  onEvent({ eventType: "done" });
  await flushMicrotasks();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: system.runId,
      phase: "error",
      error: expect.objectContaining({ code: "network" }),
    },
    false,
  );
});

it("PCM 路径指纹与匹配 Promise 拒绝都会收敛到终态", async () => {
  mocks.fingerprintPcm.mockRejectedValueOnce(new Error("worker crashed"));
  submitPcm(new Float32Array(24_000).fill(0.1), "pcm-fingerprint-reject");
  await flushMicrotasks();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: "pcm-fingerprint-reject",
      phase: "error",
      error: expect.objectContaining({ message: "worker crashed" }),
    },
    false,
  );

  mocks.matchAudio.mockRejectedValueOnce(new Error("match crashed"));
  submitPcm(new Float32Array(24_000).fill(0.1), "pcm-match-reject");
  await flushMicrotasks();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: "pcm-match-reject",
      phase: "error",
      error: expect.objectContaining({ code: "network" }),
    },
    false,
  );
});

it("PCM 路径在信号有效时收到 aborted 结果会报告网络错误", async () => {
  mocks.matchAudio.mockResolvedValueOnce({ ok: false, code: "aborted" });
  submitPcm(new Float32Array(24_000).fill(0.1), "pcm-aborted-valid-signal");
  await flushMicrotasks();
  expect(mocks.broadcast).toHaveBeenCalledWith(
    "recognition:event",
    {
      runId: "pcm-aborted-valid-signal",
      phase: "error",
      error: expect.objectContaining({ code: "network" }),
    },
    false,
  );
});

it("不足 3 秒的回退 PCM 补零到完整窗口并按真实长度定位", async () => {
  mocks.matchAudio.mockResolvedValueOnce({
    ok: true,
    songs: [{ song: { id: 13, name: "歌曲", artists: [] }, startTime: 20_000 }],
  });
  mocks.now.mockReturnValue(1_000);
  submitPcm(new Float32Array(8_000).fill(0.1), "short-pcm-run");
  await flushMicrotasks();
  expect(mocks.fingerprintPcm.mock.calls[0]![0].length).toBe(24_000);
  expect(mocks.matchAudio.mock.calls[0]![1]).toBe(3);
  expect(doneEvent().candidates?.[0]?.positionAtResult).toBe(20_000 + 1000);
});

it("长 PCM 回退最多提交 5 次匹配且 times 为 1 到 5", async () => {
  mocks.matchAudio.mockResolvedValue({ ok: true, songs: [] });
  submitPcm(new Float32Array(16 * 8000).fill(0.1), "long-pcm-run");
  await flushMicrotasks();
  expect(mocks.matchAudio).toHaveBeenCalledTimes(5);
  expect(mocks.matchAudio.mock.calls.map((call) => call[2])).toEqual([1, 2, 3, 4, 5]);
  expect(doneEvent().candidates).toEqual([]);
});
