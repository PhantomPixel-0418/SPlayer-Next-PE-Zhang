import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || "/tmp";
  return {
    dir: `${base}/splayer-ai-model-${process.pid}`,
    decryptSecret: vi.fn(async (encrypted: Buffer) => ({
      plainText: encrypted.toString("utf-8").replace(/^enc:/, ""),
      needsReEncrypt: false,
    })),
  };
});

vi.mock("@main/utils/paths", () => ({ configDir: mocks.dir }));
vi.mock("@main/utils/logger", () => ({ ipcLog: { error: vi.fn() } }));
vi.mock("@main/utils/secureStorage", () => ({
  isSecureStorageAvailable: vi.fn(async () => true),
  encryptSecret: vi.fn(async (plainText: string) => Buffer.from(`enc:${plainText}`, "utf-8")),
  decryptSecret: mocks.decryptSecret,
}));

import { getActiveAiModel, setActiveAiModel } from "./model";

const stateFile = path.join(mocks.dir, "ai-models.json");

/**
 * 构造持久化的模型配置
 * @param id - 模型标识
 * @param model - 模型名称
 * @returns 持久化条目
 */
const persistedModel = (id: string, model: string) => ({
  id,
  name: id,
  protocol: "openai-compatible",
  baseUrl: "https://example.test/v1",
  model,
  encryptedApiKey: Buffer.from(`enc:${id}-key`, "utf-8").toString("base64"),
});

describe("getActiveAiModel", () => {
  afterAll(() => {
    fs.rmSync(mocks.dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    fs.mkdirSync(mocks.dir, { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        activeModelId: "a",
        models: [persistedModel("a", "model-a"), persistedModel("b", "model-b")],
      }),
    );
    mocks.decryptSecret.mockClear();
  });

  it("解密期间切换活动模型时返回最新的活动模型", async () => {
    let releaseFirst!: () => void;
    const firstDecrypt = new Promise<void>((resolve) => (releaseFirst = resolve));
    mocks.decryptSecret.mockImplementationOnce(async (encrypted: Buffer) => {
      await firstDecrypt;
      return {
        plainText: encrypted.toString("utf-8").replace(/^enc:/, ""),
        needsReEncrypt: false,
      };
    });
    const pending = getActiveAiModel();
    await vi.waitFor(() => expect(mocks.decryptSecret).toHaveBeenCalledTimes(1));
    setActiveAiModel("b");
    releaseFirst();
    const active = await pending;
    expect(active?.model).toBe("model-b");
    expect(active?.apiKey).toBe("b-key");
  });
});
