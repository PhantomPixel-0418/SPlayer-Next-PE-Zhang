import { describe, expect, it, vi } from "vitest";
import { EAPI_DOMAIN } from "../core/config";
import type { Query } from "../core/option";
import type { RequestOptions } from "../core/request";
import type { RequestResponse } from "../core/response";
import type { RequestFn } from "../core/types";
import audioMatch from "./audio_match";

const response: RequestResponse = { status: 200, body: { code: 200 }, cookie: [] };

describe("听歌识曲模块", () => {
  it("缺少音频指纹时直接返回 400", async () => {
    const request = vi.fn();

    const result = await audioMatch({}, request as unknown as RequestFn);

    expect(result).toMatchObject({ status: 400, body: { code: 400 } });
    expect(request).not.toHaveBeenCalled();
  });

  it("固定官方 EAPI 域名与匿名 eapi 传输，忽略调用方覆盖", async () => {
    const request = vi.fn<
      (
        uri: string,
        data: Record<string, unknown>,
        options: RequestOptions,
      ) => Promise<RequestResponse>
    >(async () => response);

    await audioMatch(
      {
        audioFP: "fp",
        duration: 3,
        times: 1,
        sessionId: "session id/1",
        client: "web",
        crypto: "weapi",
        domain: "https://evil.example",
        cookie: { MUSIC_U: "login-token" },
        ua: "custom-ua",
        realIP: "1.2.3.4",
        ip: "5.6.7.8",
        e_r: true,
        checkToken: "v3",
      } satisfies Query,
      request as unknown as RequestFn,
    );

    expect(request).toHaveBeenCalledOnce();
    const [uri, body, option] = request.mock.calls[0]!;
    expect(uri).toBe("/api/music/audio/match");
    expect(body).toMatchObject({
      algorithmCode: "shazam_v2",
      duration: 3,
      times: 1,
      sessionId: "sessionid1",
      rawdata: "fp",
    });
    expect(option).toMatchObject({
      domain: EAPI_DOMAIN,
      crypto: "eapi",
      anonymous: true,
      retry: false,
    });
    expect(option.client).toBeUndefined();
    expect(option.cookie).toBeUndefined();
    expect(option.ua).not.toBe("custom-ua");
    expect(option.realIP).toBeUndefined();
    expect(option.ip).toBeUndefined();
    expect(option.e_r).toBeUndefined();
    expect(option.checkToken).toBe(false);
  });
});
