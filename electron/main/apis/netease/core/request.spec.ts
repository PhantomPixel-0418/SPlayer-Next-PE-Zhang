import { createCipheriv } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetch: vi.fn(), v3: vi.fn(), web: vi.fn() }));
vi.mock("@main/utils/proxy", () => ({ fetchWithProxy: api.fetch }));
vi.mock("./webClient", () => ({ requestWithWebClient: api.web }));
vi.mock("./checktoken", () => ({ getAntiCheatTokenV3: api.v3 }));
vi.mock("./device", () => ({
  getAnonymousToken: () => "global-anon-token",
  getDeviceId: () => "global-device",
}));

import audioMatch from "../modules/audio_match";
import { EAPI_DOMAIN, OFFICIAL_PC_USER_AGENT, OFFICIAL_PC_VERSION, OS_MAP } from "./config";
import { eapiReqDecrypt } from "./crypto";
import { createRequest } from "./request";

describe("平台请求协议与解析", () => {
  beforeEach(() => {
    api.fetch.mockReset().mockResolvedValue(new Response('{"code":200}'));
    api.v3.mockReset().mockResolvedValue("v3-fresh-token");
    api.web.mockReset().mockResolvedValue({ status: 200, body: { code: 200 }, cookie: [] });
  });

  it("网页配置路由到公共请求层，不再经过客户端凭据和自动重试", async () => {
    const data = { id: 1 };
    const options = { client: "web" as const };
    await createRequest("/api/artist/sub", data, options);
    expect(api.web).toHaveBeenCalledWith("/api/artist/sub", data, options);
    expect(api.fetch).not.toHaveBeenCalled();
    expect(api.v3).not.toHaveBeenCalled();
  });

  it("网页会话请求拒绝匿名隔离组合", async () => {
    await expect(
      createRequest("/api/music/audio/match", {}, { client: "web", anonymous: true }),
    ).rejects.toThrow("网页会话不支持匿名隔离请求");
    expect(api.web).not.toHaveBeenCalled();
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("匿名隔离请求拒绝 xeapi 与反作弊凭据组合", async () => {
    await expect(
      createRequest("/api/song", {}, { crypto: "xeapi", anonymous: true }),
    ).rejects.toThrow("匿名隔离请求不支持 xeapi 或反作弊凭据");
    await expect(
      createRequest("/api/song", {}, { crypto: "eapi", anonymous: true, checkToken: "v3" }),
    ).rejects.toThrow("匿名隔离请求不支持 xeapi 或反作弊凭据");
    expect(api.fetch).not.toHaveBeenCalled();
    expect(api.v3).not.toHaveBeenCalled();
  });

  it("原收藏请求不获取反作弊凭据", async () => {
    await createRequest("/api/playlist/subscribe", { id: 1 }, { crypto: "eapi" });
    expect(api.v3).not.toHaveBeenCalled();
    const [, init] = api.fetch.mock.calls[0];
    expect(init.headers["X-antiCheatToken"]).toBeUndefined();
    const params = new URLSearchParams(init.body);
    const decrypted = eapiReqDecrypt(params.get("params")!);
    expect(decrypted?.data).toMatchObject({ id: 1 });
    expect(decrypted?.data).not.toMatchObject({
      header: { "X-antiCheatToken": expect.anything() },
    });
  });

  it("歌单收藏请求超时后不重发写入", async () => {
    api.fetch.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));

    await expect(
      createRequest("/api/playlist/subscribe", { id: 1 }, { crypto: "eapi", retry: false }),
    ).rejects.toMatchObject({ response: { status: 502 } });

    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it("v3 接口仍然使用 v3 凭据", async () => {
    await createRequest("/api/radio/like", { id: 1 }, { crypto: "eapi", checkToken: "v3" });
    expect(api.v3).toHaveBeenCalledTimes(1);
    const [, init] = api.fetch.mock.calls[0];
    expect(init.headers["X-antiCheatToken"]).toBe("v3-fresh-token");
    const decrypted = eapiReqDecrypt(new URLSearchParams(init.body).get("params")!);
    expect(decrypted?.data).toMatchObject({ header: { "X-antiCheatToken": "v3-fresh-token" } });
  });

  it("HTTP 200 的 HTML 错误页面不能伪装为成功响应", async () => {
    api.fetch.mockResolvedValueOnce(new Response("<html>gateway error</html>"));
    await expect(createRequest("/api/playlist/detail", { id: 1 }, {})).rejects.toMatchObject({
      response: { status: 502, body: { code: 502 } },
    });
  });

  it("加密响应无法解包时不能返回业务成功", async () => {
    api.fetch.mockResolvedValueOnce(new Response("invalid encrypted body"));
    await expect(
      createRequest("/api/playlist/detail", { id: 1 }, { e_r: true }),
    ).rejects.toMatchObject({ response: { status: 502, body: { code: 502 } } });
  });

  it("有效加密 JSON 响应正常解包", async () => {
    const cipher = createCipheriv("aes-128-ecb", Buffer.from("e82ckenh8dichen8"), null);
    const encrypted = Buffer.concat([cipher.update('{"code":200,"ids":[1]}'), cipher.final()]);
    api.fetch.mockResolvedValueOnce(new Response(encrypted));
    await expect(createRequest("/api/song", {}, { e_r: true })).resolves.toMatchObject({
      status: 200,
      body: { code: 200, ids: [1] },
    });
  });

  it("识曲模块经 createOption 将匿名与禁重试选项送达请求层，仅请求一次且使用固定 PC 身份", async () => {
    api.fetch.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));

    await expect(
      audioMatch(
        {
          audioFP: "fp",
          duration: 3,
          times: 2,
          sessionId: "sid",
          client: "web",
          crypto: "weapi",
          domain: "https://evil.example",
          cookie: {
            MUSIC_U: "login-token",
            MUSIC_A: "anon-token",
            NMTID: "nmt-id",
          },
          ua: "custom-ua",
          realIP: "1.2.3.4",
          ip: "5.6.7.8",
          checkToken: "v3",
        },
        createRequest,
      ),
    ).rejects.toMatchObject({ response: { status: 502 } });

    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(api.web).not.toHaveBeenCalled();
    expect(api.v3).not.toHaveBeenCalled();
    const [url, init] = api.fetch.mock.calls[0]!;
    expect(url).toBe(`${EAPI_DOMAIN}/eapi/music/audio/match`);
    expect(init.headers["User-Agent"]).toBe(OFFICIAL_PC_USER_AGENT);
    const cookieHeader = String(init.headers.Cookie);
    expect(cookieHeader).not.toContain("MUSIC_U");
    expect(cookieHeader).not.toContain("MUSIC_A");
    expect(cookieHeader).not.toContain("NMTID");
    expect(cookieHeader).not.toContain("global-anon-token");
    expect(cookieHeader).not.toContain("global-device");

    const decrypted = eapiReqDecrypt(new URLSearchParams(String(init.body)).get("params")!);
    const payload = decrypted?.data as {
      header: Record<string, string>;
      algorithmCode?: string;
      duration?: number;
      times?: number;
      sessionId?: string;
      rawdata?: string;
    };
    expect(payload).toMatchObject({
      algorithmCode: "shazam_v2",
      duration: 3,
      times: 2,
      sessionId: "sid",
      rawdata: "fp",
    });
    expect(payload.header).toMatchObject({
      os: OS_MAP.pc.os,
      osver: OS_MAP.pc.osver,
      appver: OFFICIAL_PC_VERSION,
      channel: OS_MAP.pc.channel,
      deviceId: expect.any(String),
    });
    expect(payload.header.deviceId).not.toBe("global-device");
    expect(payload.header.MUSIC_U).toBeUndefined();
    expect(payload.header.MUSIC_A).toBeUndefined();
    expect(payload.header.NMTID).toBeUndefined();
  });

  it("匿名隔离请求不携带登录态、复用固定匿名设备身份且禁用重试", async () => {
    api.fetch
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    const options = {
      crypto: "eapi" as const,
      anonymous: true,
      retry: false as const,
      cookie: {
        MUSIC_U: "login-token",
        MUSIC_A: "anon-token",
        NMTID: "nmt-id",
        _ntes_nuid: "login-nuid",
      },
    };

    await expect(createRequest("/api/music/audio/match", {}, options)).rejects.toMatchObject({
      response: { status: 502 },
    });
    await expect(createRequest("/api/music/audio/match", {}, options)).rejects.toMatchObject({
      response: { status: 502 },
    });

    expect(api.fetch).toHaveBeenCalledTimes(2);
    const cookieOf = (index: number): string =>
      String(api.fetch.mock.calls[index]![1].headers.Cookie);
    const first = cookieOf(0);
    const second = cookieOf(1);
    for (const cookie of [first, second]) {
      expect(cookie).not.toContain("MUSIC_U");
      expect(cookie).not.toContain("MUSIC_A");
      expect(cookie).not.toContain("NMTID");
      expect(cookie).not.toContain("login-nuid");
      expect(cookie).not.toContain("global-anon-token");
      expect(cookie).not.toContain("global-device");
    }
    const deviceIdOf = (cookie: string): string => cookie.match(/deviceId=([^;]+)/)?.[1] ?? "";
    expect(deviceIdOf(first)).not.toBe("");
    expect(deviceIdOf(second)).toBe(deviceIdOf(first));
  });
});
