/**
 * 听歌识曲匹配
 *
 * 按官方 PC 客户端的 eapi 参数提交 AFP 指纹，接口不依赖登录态
 */

import { randomBytes } from "node:crypto";
import { EAPI_DOMAIN } from "../core/config";
import { createOption } from "../core/option";
import type { NeteaseModule } from "../core/types";

const OFFICIAL_PC_VERSION = "3.1.37.205354";
const OFFICIAL_PC_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 NeteaseMusicDesktop/${OFFICIAL_PC_VERSION}`;

/** 生成合法的会话 id */
const normalizeSessionId = (value: unknown): string => {
  const text = typeof value === "string" ? value : "";
  const cleaned = text.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return cleaned || randomBytes(8).toString("hex");
};

/**
 * 根据 AFP 指纹匹配在线歌曲
 * @param query - 指纹、音频片段时长、尝试次数与 sessionId
 * @returns 匹配接口响应
 */
const audioMatch: NeteaseModule = (query, request) => {
  const fingerprint = typeof query.audioFP === "string" ? query.audioFP : "";
  if (!fingerprint) {
    return Promise.resolve({
      status: 400,
      body: { code: 400, msg: "缺少音频指纹" },
      cookie: [],
    });
  }

  const duration = Math.min(16, Math.max(1, Math.round(Number(query.duration) || 4)));
  const times = Math.min(5, Math.max(1, Math.round(Number(query.times) || 1)));
  // 固定官方 EAPI 域名与匿名加密传输，忽略调用方传入的域名或网页客户端覆盖
  const option = createOption(
    {
      domain: EAPI_DOMAIN,
      ua: OFFICIAL_PC_USER_AGENT,
      anonymous: true,
      retry: false,
    },
    "eapi",
  );

  return request(
    "/api/music/audio/match",
    {
      algorithmCode: "shazam_v2",
      times,
      sessionId: normalizeSessionId(query.sessionId),
      duration,
      rawdata: fingerprint,
      from: "pc_back_discern",
      decrypt: "1",
    },
    option,
  );
};

export default audioMatch;
