import { EventEmitter } from "node:events";
import type { Track, PlayerState, LoadResult } from "@shared/types/player";
import type { LyricLine, LyricSpan, LyricWord } from "lyric-kit";
import type { LyricData } from "@shared/types/lyrics";

import type {
  NowPlayingSnapshot,
  NowPlayingPositionSync,
  NowPlayingLyricOffsetSync,
} from "@shared/types/nowPlaying";
import { store } from "@main/store";

type NowPlayingEvents = {
  /** 歌曲切换 */
  "track-change": [{ track: Track | null }];
  /** 歌词内容变化 */
  "lyric-change": [NowPlayingSnapshot];
  /** 播放位置锚点 */
  "position-sync": [NowPlayingPositionSync];
  /** 当前曲目歌词偏移变化 */
  "lyric-offset-change": [NowPlayingLyricOffsetSync];
  /** 当前曲目喜欢状态变化 */
  "like-state-change": [{ liked: boolean }];
  /** 权威曲目或加载状态变化 */
  "authoritative-change": [];
};

/** 当前歌曲轻量信息 */
let currentTrack: Track | null = null;
/** 当前歌曲的完整解析歌词 */
let currentLyric: LyricLine[] = [];
/** 当前激活的歌词源 */
let currentSource: LyricData = null;
/** 最近一次播放位置（毫秒） */
let lastPosition = 0;
/** lastPosition 真实成立的墙钟时刻（Date.now 毫秒），用于补偿其过期时长 */
let lastPositionAt = 0;
let pendingTransition: { trackId: string; anchor: NonNullable<LoadResult["playback"]> } | null =
  null;

/**
 * 保留新曲的真实锚点，等界面提交对应歌词时一起切换
 * @param trackId - 新曲标识
 * @param anchor - 引擎交接时的位置与状态
 */
export const prepareTransition = (
  trackId: string,
  anchor: NonNullable<LoadResult["playback"]>,
): void => {
  pendingTransition = { trackId, anchor };
};
/** 当前是否处于播放态 */
let playing = false;
/** 完整播放状态，区分 stopped 与 paused */
let playState: PlayerState = "idle";
/** 当前播放速度倍率（0.5 ~ 2.0） */
let playSpeed = 1.0;
/** 当前曲目对应的歌词偏移（ms，正值为歌词提前） */
let currentLyricOffsetMs = 0;
/** 当前曲目是否已喜欢 */
let currentLiked = false;
/** 主进程播放器最近成功加载曲目的权威元数据，用于校验播放器增强授权 */
let authoritativeTrack: Track | null = null;
/** 正在进行的权威曲目加载数量 */
let authoritativeLoadsInFlight = 0;

/** 内部事件总线 */
const emitter = new EventEmitter<NowPlayingEvents>();

/**
 * 仅保留公开的歌词片段字段，剔除展示层附加数据
 * @param span - 歌词片段
 * @returns 公开字段组成的片段
 */
const toPublicSpan = (span: LyricSpan): LyricSpan => ({
  word: span.word,
  startTime: span.startTime,
  endTime: span.endTime,
});

/**
 * 仅保留公开的歌词单词字段，递归过滤注音中的附加数据
 * @param word - 歌词单词
 * @returns 公开字段组成的单词
 */
const toPublicWord = (word: LyricWord): LyricWord => {
  const result: LyricWord = {
    word: word.word,
    startTime: word.startTime,
    endTime: word.endTime,
  };
  if (word.romanWord !== undefined) result.romanWord = word.romanWord;
  if (word.obscene !== undefined) result.obscene = word.obscene;
  if (word.ruby !== undefined) result.ruby = word.ruby.map(toPublicSpan);
  if (word.emptyBeat !== undefined) result.emptyBeat = word.emptyBeat;
  return result;
};

/**
 * 仅保留公开的歌词行字段，避免 agentName、agentLabel 等展示字段进入对外载荷
 * @param line - 歌词行
 * @returns 公开字段组成的歌词行
 */
const toPublicLine = (line: LyricLine): LyricLine => {
  const result: LyricLine = {
    words: line.words.map(toPublicWord),
    translatedLyric: line.translatedLyric,
    romanLyric: line.romanLyric,
    startTime: line.startTime,
    endTime: line.endTime,
    isBG: line.isBG,
    isDuet: line.isDuet,
  };
  if (line.id !== undefined) result.id = line.id;
  if (line.language !== undefined) result.language = line.language;
  if (line.agentId !== undefined) result.agentId = line.agentId;
  if (line.songPart !== undefined) result.songPart = line.songPart;
  if (line.blockIndex !== undefined) result.blockIndex = line.blockIndex;
  return result;
};

/**
 * 偏移存储 key：按（曲目, 歌词源）区分，各来源时间轴独立，在线歌词按平台再分
 * @param trackId - 曲目 ID
 * @param source - 歌词源，null（歌词未加载）时退化为裸 trackId
 */
const offsetKey = (trackId: string, source: LyricData): string => {
  if (!source) return trackId;
  const src =
    source.source === "online" && source.platform ? `online:${source.platform}` : source.source;
  return `${trackId}|${src}`;
};

/**
 * 从存储中读取指定曲目当前歌词源的偏移
 * @param trackId - 曲目 ID
 * @param source - 歌词源
 * @returns 偏移值（毫秒），缺省视为 0
 */
const readOffset = (trackId: string | null | undefined, source: LyricData): number => {
  if (!trackId) return 0;
  return store.get("player.lyricOffsets")?.[offsetKey(trackId, source)] ?? 0;
};

/** 当前生效偏移对应的存储 key，用于检测曲目/歌词源变化 */
let currentOffsetKey = "";

/**
 * 同步当前播放状态
 * @param track - 当前曲目
 * @param lyric - 当前歌词
 * @param source - 当前歌词源
 */
export const update = (track: Track | null, lyric: LyricLine[], source: LyricData): void => {
  // 先完成公开快照转换，转换失败时保持上一份完整状态且不广播变更
  const nextLyric = lyric.map(toPublicLine);
  const trackChanged = (currentTrack?.id ?? null) !== (track?.id ?? null);
  currentTrack = track;
  currentLyric = nextLyric;
  currentSource = source;
  if (pendingTransition && pendingTransition.trackId === track?.id) {
    const { anchor } = pendingTransition;
    lastPosition = anchor.position;
    lastPositionAt = anchor.timestamp;
    playing = anchor.state === "playing";
    playState = anchor.state;
    playSpeed = anchor.speed;
    pendingTransition = null;
  } else if (trackChanged) {
    // 重置播放进度
    lastPosition = 0;
    lastPositionAt = Date.now();
    pendingTransition = null;
  }
  if (trackChanged) {
    emitter.emit("track-change", { track });
    if (!track && currentLiked) {
      currentLiked = false;
      emitter.emit("like-state-change", { liked: false });
    }
  }
  // 曲目或歌词源任一变化都重读偏移并广播
  const key = track?.id ? offsetKey(track.id, source) : "";
  if (trackChanged || key !== currentOffsetKey) {
    currentOffsetKey = key;
    currentLyricOffsetMs = readOffset(track?.id, source);
    emitter.emit("lyric-offset-change", {
      trackId: track?.id ?? null,
      source,
      offsetMs: currentLyricOffsetMs,
    });
  }
  emitter.emit("lyric-change", snapshot());
};

/**
 * 同步播放位置
 * @param positionMs - 播放位置（毫秒）
 * @param isPlaying - 是否处于播放态
 */
export const onPosition = (positionMs: number, isPlaying: boolean): void => {
  lastPosition = positionMs;
  lastPositionAt = Date.now();
  playing = isPlaying;
  if (isPlaying) playState = "playing";
  emitter.emit("position-sync", {
    position: positionMs,
    playing: isPlaying,
    state: playState,
    speed: playSpeed,
    sendTimestamp: lastPositionAt,
  });
};

/**
 * 同步播放状态
 * @param state - 引擎播放状态（idle/loading/playing/paused/stopped）
 */
export const onPlayStateChange = (state: PlayerState): void => {
  playState = state;
  playing = state === "playing";
  emitter.emit("position-sync", {
    position: lastPosition,
    playing,
    state,
    speed: playSpeed,
    // 暂停态接收端不补偿延迟，恢复态不能用陈旧时间戳，故取当前时刻
    sendTimestamp: Date.now(),
  });
};

/**
 * 同步播放速度
 * @param speed - 播放速度倍率（0.5 ~ 2.0）
 *
 * 立即广播一帧 position-sync，让窗口当帧换挡，无需等待下一个 5Hz 周期
 */
export const onSpeedChange = (speed: number): void => {
  playSpeed = Number.isFinite(speed) ? speed : 1.0;
  emitter.emit("position-sync", {
    position: lastPosition,
    playing,
    state: playState,
    speed: playSpeed,
    sendTimestamp: lastPositionAt || Date.now(),
  });
};

/**
 * 单曲偏移的合理上限（毫秒）
 * 超过视为误输入，clamp 防止极端值
 */
const LYRIC_OFFSET_LIMIT_MS = 60_000;

/**
 * 同步当前曲目喜欢状态
 * @param liked - 是否已喜欢
 */
export const onLikeStateChange = (liked: boolean): void => {
  if (currentLiked === liked) return;
  currentLiked = liked;
  emitter.emit("like-state-change", { liked });
};

/**
 * 写入指定曲目的歌词偏移；0 视为清除
 * 偏移跟随当前歌词源，持久化到 store 并在影响当前曲目时广播
 * @param trackId - 目标 Track.id
 * @param offsetMs - 偏移值（毫秒），自动 clamp 到 ±60s
 */
export const setLyricOffset = (trackId: string, offsetMs: number): void => {
  if (!trackId) return;
  // IPC 进来可能是 NaN/Infinity，会污染所有下游时间叠加计算，统一视为清除
  const normalized = Number.isFinite(offsetMs) ? Math.trunc(offsetMs) : 0;
  const value = Math.max(-LYRIC_OFFSET_LIMIT_MS, Math.min(LYRIC_OFFSET_LIMIT_MS, normalized));
  const key = offsetKey(trackId, currentSource);
  const map = { ...(store.get("player.lyricOffsets") ?? {}) };
  if (value === 0) delete map[key];
  else map[key] = value;
  store.set("player.lyricOffsets", map);
  // 影响当前曲目则更新运行时缓存并广播
  if (currentTrack && currentTrack.id === trackId) {
    currentLyricOffsetMs = value;
    emitter.emit("lyric-offset-change", { trackId, source: currentSource, offsetMs: value });
  }
};

/**
 * 记录主进程播放器实际成功加载的曲目，与渲染端展示快照分离
 * @param track - 播放器加载的权威曲目元数据，停止或卸载时传 null
 */
export const setAuthoritativeTrack = (track: Track | null): void => {
  authoritativeTrack = track;
  emitter.emit("authoritative-change");
};

/** 获取主进程播放器实际成功加载的权威曲目 */
export const getAuthoritativeTrack = (): Track | null => authoritativeTrack;

/** 标记一次原生加载或交叉交接开始，用于延迟核定播放器增强类别 */
export const beginAuthoritativeLoad = (): void => {
  authoritativeLoadsInFlight += 1;
  emitter.emit("authoritative-change");
};

/** 标记一次权威曲目加载流程结束并通知等待方重新核定 */
export const finishAuthoritativeLoad = (): void => {
  if (authoritativeLoadsInFlight > 0) authoritativeLoadsInFlight -= 1;
  emitter.emit("authoritative-change");
};

/** 是否存在尚未完成的权威曲目加载 */
export const isAuthoritativeLoadInFlight = (): boolean => authoritativeLoadsInFlight > 0;

/** 订阅权威曲目与加载状态变化 */
export const onAuthoritativeStateChange = (listener: () => void): (() => void) => {
  emitter.on("authoritative-change", listener);
  return () => emitter.off("authoritative-change", listener);
};

/** 拉取当前完整状态 */
export const snapshot = (): NowPlayingSnapshot => ({
  track: currentTrack,
  lyric: currentLyric,
  source: currentSource,
  position: lastPosition,
  playing,
  state: playState,
  speed: playSpeed,
  lyricOffsetMs: currentLyricOffsetMs,
  // 用 position 的成立时刻，接收端据此补偿其过期时长
  sendTimestamp: lastPositionAt || Date.now(),
});

/** 获取不含完整歌词正文的轻量播放快照 */
export const lightSnapshot = () => ({
  track: currentTrack,
  position: lastPosition,
  playing,
  state: playState,
  speed: playSpeed,
  liked: currentLiked,
  lyricOffsetMs: currentLyricOffsetMs,
  lyricAvailable: currentLyric.length > 0,
  lyricLineCount: currentLyric.length,
  sendTimestamp: lastPositionAt || Date.now(),
});

/** 获取当前曲目的完整歌词快照 */
export const lyricSnapshot = () => ({
  trackId: currentTrack?.id ?? null,
  lyric: currentLyric,
  source: currentSource,
  lyricOffsetMs: currentLyricOffsetMs,
});

/** 清空 */
export const clear = (): void => {
  pendingTransition = null;
  authoritativeTrack = null;
  authoritativeLoadsInFlight = 0;
  emitter.emit("authoritative-change");
  currentTrack = null;
  currentLyric = [];
  currentSource = null;
  currentLyricOffsetMs = 0;
  currentOffsetKey = "";
  if (currentLiked) {
    currentLiked = false;
    emitter.emit("like-state-change", { liked: false });
  }
  emitter.emit("lyric-change", snapshot());
  emitter.emit("lyric-offset-change", { trackId: null, source: null, offsetMs: 0 });
};

/** 订阅歌曲切换 */
export const onTrackChange = (listener: (data: { track: Track | null }) => void): (() => void) => {
  emitter.on("track-change", listener);
  return () => emitter.off("track-change", listener);
};

/** 订阅歌词内容变化 */
export const onLyricChange = (listener: (snap: NowPlayingSnapshot) => void): (() => void) => {
  emitter.on("lyric-change", listener);
  return () => emitter.off("lyric-change", listener);
};

/** 订阅播放位置锚点 */
export const onPositionSync = (listener: (data: NowPlayingPositionSync) => void): (() => void) => {
  emitter.on("position-sync", listener);
  return () => emitter.off("position-sync", listener);
};

/** 订阅当前曲目歌词偏移变化 */
export const onLyricOffsetChange = (
  listener: (data: NowPlayingLyricOffsetSync) => void,
): (() => void) => {
  emitter.on("lyric-offset-change", listener);
  return () => emitter.off("lyric-offset-change", listener);
};

/** 订阅当前曲目喜欢状态变化 */
export const onLikeStateChangeEvent = (
  listener: (data: { liked: boolean }) => void,
): (() => void) => {
  emitter.on("like-state-change", listener);
  return () => emitter.off("like-state-change", listener);
};
