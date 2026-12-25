import { ipcMain } from "electron";
import { broadcast } from "@main/utils/broadcast";
import { ipcLog } from "@main/utils/logger";
import { wsBroadcast } from "@main/server/broadcast";
import * as nowPlaying from "@main/services/nowPlaying";
import type { NowPlayingUpdatePayload } from "@shared/types/nowPlaying";

export const registerNowPlayingIpc = (): void => {
  // 渲染进程同步当前播放状态到主进程；转换失败时隔离异常并向发送窗口确认拒绝
  ipcMain.handle("nowPlaying:update", (_event, payload: NowPlayingUpdatePayload) => {
    try {
      nowPlaying.update(payload.track, payload.lyric, payload.source);
      return true;
    } catch (error) {
      ipcLog.error("拒绝无效歌词快照更新", error);
      return false;
    }
  });

  // 渲染进程写入指定曲目的歌词偏移
  ipcMain.on("nowPlaying:setLyricOffset", (_event, trackId: string, offsetMs: number) => {
    nowPlaying.setLyricOffset(trackId, offsetMs);
  });

  // 窗口拉取当前完整快照
  ipcMain.handle("nowPlaying:requestSnapshot", () => nowPlaying.snapshot());

  // 订阅 service 事件：同时广播给渲染端窗口和外部 WS 客户端
  // position-sync 高频（5Hz），WS 端走 HIGH_FREQ_EVENTS 过滤自动跳过
  nowPlaying.onTrackChange((data) => {
    broadcast("nowPlaying:track-change", data);
    wsBroadcast({ type: "track", data });
  });
  nowPlaying.onLyricChange((snap) => {
    broadcast("nowPlaying:lyric-change", snap);
    wsBroadcast({ type: "lyric", data: { source: snap.source, lyric: snap.lyric } });
  });
  // 仅播放中的高频位置同步限制可见窗口，暂停/停止状态送达全部窗口
  nowPlaying.onPositionSync((data) => broadcast("nowPlaying:position-sync", data, data.playing));
  nowPlaying.onLyricOffsetChange((data) => {
    broadcast("nowPlaying:lyric-offset-change", data);
    wsBroadcast({ type: "lyricOffset", data });
  });
  nowPlaying.onLikeStateChangeEvent((data) => {
    wsBroadcast({ type: "likeStateChanged", data });
  });
};
