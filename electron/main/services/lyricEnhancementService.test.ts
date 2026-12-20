import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLyricEnhancementService } from "./lyricEnhancementService";
import type { LyricEnhancementRequest } from "@shared/types/lyricEnhancement";

/** 创建包含日语原文的翻译请求 */
const input = (): LyricEnhancementRequest => ({
  versionKey: "v1",
  locale: "en-US",
  translate: true,
  pronunciation: false,
  pronunciationGranularity: "word",
  ruby: false,
  lines: [
    {
      words: [{ word: "こんにちは", startTime: 0, endTime: 1 }],
      translatedLyric: "",
      romanLyric: "",
      language: "ja",
      startTime: 0,
      endTime: 1,
      isBG: false,
      isDuet: false,
    },
  ],
});
/**
 * 创建兼容接口的模拟响应
 * @param lines - 模型返回的行补丁
 * @returns 模拟 HTTP 响应
 */
const openai = (lines: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lines }) } }] }));

test("OpenAI 请求、缓存隔离及失败不会覆盖原文", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  let model = "one";
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model,
      apiKey: "secret",
    }),
    fetch: async (url, options) => {
      calls++;
      assert.equal(url, "https://example.test/v1/chat/completions");
      assert.equal((options?.headers as Record<string, string>).authorization, "Bearer secret");
      return calls === 3
        ? new Response("private provider error", { status: 500 })
        : openai([{ id: 0, translation: "hello" }]);
    },
  });
  const first = await service.enhanceLyrics(input());
  assert.equal(first.lines[0].translatedLyric, "hello");
  assert.equal(first.lines[0].words[0].word, "こんにちは");
  await service.enhanceLyrics(input());
  assert.equal(calls, 1);
  model = "two";
  await service.enhanceLyrics(input());
  assert.equal(calls, 2);
  const bad = input();
  bad.versionKey = "other";
  const result = await service.enhanceLyrics(bad);
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, ["AI 歌词翻译失败"]);
  assert.ok(!JSON.stringify(result).includes("private provider error"));
});

test("已有目标语言译文时不再生成翻译", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const request = input();
  request.locale = "zh-CN";
  request.lines[0].translatedLyric = "再见了";
  const zh = await service.enhanceLyrics(request);
  assert.equal(calls, 0);
  assert.equal(zh.lines[0].translatedLyric, "再见了");
  request.locale = "en-US";
  request.lines[0].translatedLyric = "Goodbye";
  const en = await service.enhanceLyrics(request);
  assert.equal(calls, 0);
  assert.equal(en.lines[0].translatedLyric, "Goodbye");
});

test("Anthropic 发音请求保留英文并按原片段输出", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "anthropic",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (url, options) => {
      assert.equal(url, "https://example.test/v1/messages");
      const headers = options?.headers as Record<string, string>;
      assert.equal(headers["x-api-key"], "secret");
      assert.equal(headers["anthropic-version"], "2023-06-01");
      const prompt = JSON.parse(options!.body as string).messages[0].content as string;
      assert.ok(prompt.includes("lexical words"));
      assert.ok(prompt.includes("Jyutping"));
      assert.ok(!prompt.includes("Hello there"));
      return new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: JSON.stringify({ lines: [{ id: 0, romanWords: ["konnichiwa"] }] }),
            },
          ],
        }),
      );
    },
  });
  const request = input();
  request.translate = false;
  request.pronunciation = true;
  request.lines.push({
    ...request.lines[0],
    language: "und-Latn",
    words: [{ word: "Hello there", startTime: 0, endTime: 1, romanWord: "existing" }],
  });
  const result = await service.enhanceLyrics(request);
  assert.equal(result.lines[0].words[0].romanWord, "konnichiwa");
  assert.equal(result.lines[1].words[0].romanWord, "existing");
});

test("补充日语注音写入假名", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => openai([{ id: 0, ruby: { "0": "きみ" } }]),
  });
  const request = input();
  request.translate = false;
  request.ruby = true;
  request.lines[0].words = [
    { word: "君", startTime: 0, endTime: 1 },
    { word: "の", startTime: 1, endTime: 2 },
  ];
  const result = await service.enhanceLyrics(request);
  assert.deepEqual(result.lines[0].words[0].ruby, [{ word: "きみ", startTime: 0, endTime: 1 }]);
  assert.equal(result.lines[0].words[1].ruby, undefined);
  assert.equal(result.lines[0].generatedRuby?.method, "llm");
  assert.deepEqual(result.warnings, []);
});

test("逐字粒度下仅有整行音译时仍补充逐字发音", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, romanWords: ["kimi", " wa"] }]);
    },
  });
  const request = input();
  request.translate = false;
  request.pronunciation = true;
  request.pronunciationGranularity = "word";
  request.lines[0].words = [
    { word: "君", startTime: 0, endTime: 1 },
    { word: "は", startTime: 1, endTime: 2 },
  ];
  request.lines[0].romanLyric = "kimi wa";
  const result = await service.enhanceLyrics(request);
  assert.equal(calls, 1);
  assert.equal(result.lines[0].words[0].romanWord, "kimi");
  assert.equal(result.lines[0].words[1].romanWord, " wa");
  assert.equal(result.lines[0].generatedPronunciation?.method, "llm");
});

test("已有逐字音译时逐行粒度也不再生成整行音译", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, romanLyric: "kimi wa" }]);
    },
  });
  const request = input();
  request.translate = false;
  request.pronunciation = true;
  request.pronunciationGranularity = "line";
  request.lines[0].words = [
    { word: "君", startTime: 0, endTime: 1, romanWord: "kimi" },
    { word: "は", startTime: 1, endTime: 2, romanWord: " wa" },
  ];
  const result = await service.enhanceLyrics(request);
  assert.equal(calls, 0);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.lines[0].romanLyric, "");
});

test("逐行发音增强只写整行音译", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      const prompt = JSON.parse(options!.body as string).messages[0].content as string;
      assert.ok(prompt.includes("Jyutping"));
      return openai([{ id: 0, romanLyric: "konnichiwa" }]);
    },
  });
  const request = input();
  request.translate = false;
  request.pronunciation = true;
  request.pronunciationGranularity = "line";
  request.lines[0].words = [
    { word: "こんにちは", startTime: 0, endTime: 1 },
    { word: "", startTime: 1, endTime: 2 },
  ];
  const result = await service.enhanceLyrics(request);
  assert.equal(result.lines[0].romanLyric, "konnichiwa");
  assert.equal(result.lines[0].words[0].romanWord, undefined);
  assert.equal(result.lines[0].generatedPronunciation?.method, "llm");
  assert.deepEqual(result.warnings, []);
});

test("粤语等非日语 CJK 行同样参与发音增强", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      calls++;
      const prompt = JSON.parse(options!.body as string).messages[0].content as string;
      assert.ok(prompt.includes("Jyutping"));
      return openai([{ id: 0, romanWords: ["go2"] }]);
    },
  });
  const request = input();
  request.translate = false;
  request.pronunciation = true;
  request.lines[0].language = "zh-CN";
  // 扩展区汉字不在基本平面内，仍需触发音译
  request.lines[0].words = [{ word: "𠮶", startTime: 0, endTime: 1 }];
  const result = await service.enhanceLyrics(request);
  assert.equal(calls, 1);
  assert.equal(result.lines[0].words[0].romanWord, "go2");
});

test("发音增强跳过逻辑的边界", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, romanLyric: "kimi wa", romanWords: ["kimi", "wa"] }]);
    },
  });

  const run = async (mutate: (request: LyricEnhancementRequest) => void) => {
    calls = 0;
    const request = input();
    request.translate = false;
    request.ruby = false;
    request.pronunciation = true;
    mutate(request);
    const result = await service.enhanceLyrics(request);
    return { calls, warnings: result.warnings };
  };

  // 逐字粒度：所有实义词已带 romanWord 则跳过
  assert.deepEqual(
    await run((request) => {
      request.pronunciationGranularity = "word";
      request.lines[0].words = [
        { word: "君", romanWord: "きみ", startTime: 0, endTime: 1 },
        { word: "は", romanWord: "わ", startTime: 1, endTime: 2 },
      ];
    }),
    { calls: 0, warnings: [] },
  );

  // 逐字粒度：空格填充的 romanWord 不算已有，仍请求
  assert.deepEqual(
    await run((request) => {
      request.pronunciationGranularity = "word";
      request.lines[0].words = [
        { word: "君", romanWord: "   ", startTime: 0, endTime: 1 },
        { word: "は", romanWord: "", startTime: 1, endTime: 2 },
      ];
    }),
    { calls: 1, warnings: [] },
  );

  // 逐行粒度：已有 romanLyric 则跳过，与词级 romanWord 无关
  assert.deepEqual(
    await run((request) => {
      request.pronunciationGranularity = "line";
      request.lines[0].romanLyric = "kimi wa";
    }),
    { calls: 0, warnings: [] },
  );

  // 仅含标点的行不匹配 CJK 字符集，天然不请求
  assert.deepEqual(
    await run((request) => {
      request.lines[0].words = [{ word: "!!!", startTime: 0, endTime: 1 }];
    }),
    { calls: 0, warnings: [] },
  );
});

test("已有汉字注音时不再调用注音模型", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, ruby: { "0": "きみ" } }]);
    },
  });
  const request = input();
  request.translate = false;
  request.ruby = true;
  request.lines[0].words = [
    {
      word: "君",
      startTime: 0,
      endTime: 1,
      ruby: [{ word: "きみ", startTime: 0, endTime: 1 }],
    },
    { word: "は", startTime: 1, endTime: 2 },
  ];
  const result = await service.enhanceLyrics(request);
  assert.equal(calls, 0);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.lines[0].generatedRuby, undefined);
});

test("汉字词缺少有效注音时仍调用注音模型", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, ruby: { "0": "きみ" } }]);
    },
  });
  const request = input();
  request.translate = false;
  request.ruby = true;
  request.lines[0].words = [
    {
      word: "君",
      startTime: 0,
      endTime: 1,
      ruby: [{ word: " ", startTime: 0, endTime: 1 }],
    },
    { word: "は", startTime: 1, endTime: 2 },
  ];
  const result = await service.enhanceLyrics(request);
  assert.equal(calls, 1);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.lines[0].words[0].ruby, [{ word: "きみ", startTime: 0, endTime: 1 }]);
  assert.equal(result.lines[0].generatedRuby?.method, "llm");
});

test("并发请求合并，清理后旧请求不写回缓存", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      if (calls === 1) await gate;
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const one = service.enhanceLyrics(input());
  const two = service.enhanceLyrics(input());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  await service.clearLyricEnhancementCache();
  release();
  await Promise.all([one, two]);
  assert.equal(fs.existsSync(dir), false);
  await service.enhanceLyrics(input());
  assert.equal(calls, 2);
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith(".json")).length, 1);
});

test("取消增强请求会中止模型请求且不写回缓存", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let requestSignal: AbortSignal | undefined;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      requestSignal = options?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        requestSignal!.addEventListener("abort", () => reject(requestSignal!.reason), {
          once: true,
        });
      });
    },
  });
  const controller = new AbortController();
  const pending = service.enhanceLyrics(input(), controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(requestSignal);
  controller.abort();
  const result = await pending;
  assert.equal(requestSignal?.aborted, true);
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("共享增强请求仅在全部调用者取消时中止模型请求", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  let requestSignal: AbortSignal | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      calls++;
      requestSignal = options?.signal ?? undefined;
      await gate;
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const controller = new AbortController();
  const cancelled = service.enhanceLyrics(input(), controller.signal);
  const shared = service.enhanceLyrics(input());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  controller.abort();
  const cancelledResult = await cancelled;
  assert.equal(cancelledResult.lines[0].translatedLyric, "");
  assert.deepEqual(cancelledResult.warnings, []);
  assert.equal(requestSignal?.aborted, false);
  release();
  const sharedResult = await shared;
  assert.equal(sharedResult.lines[0].translatedLyric, "hello");
  assert.deepEqual(sharedResult.warnings, []);
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith(".json")).length, 1);
});

test("补丁完成后、缓存提交前取消不写回缓存", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  let requestSignal: AbortSignal | undefined;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      requestSignal = options?.signal ?? undefined;
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          choices: [
            { message: { content: JSON.stringify({ lines: [{ id: 0, translation: "hello" }] }) } },
          ],
        }),
      );
      let sent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoded };
            },
            cancel: async () => {
              controller.abort();
            },
          }),
        },
      } as unknown as Response;
    },
  });
  const result = await service.enhanceLyrics(input(), controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requestSignal?.aborted, true);
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("非法输入不访问模型", async () => {
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: "unused",
    getActiveAiModel: async () => {
      calls++;
      return null;
    },
    fetch,
  });
  const request = input();
  request.lines[0].words[0].word = "x".repeat(2001);
  assert.ok((await service.enhanceLyrics(request)).warnings.length);
  assert.equal(calls, 0);
});

test("翻译响应错误时仍保留发音增强", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      const prompt = JSON.parse(options!.body as string).messages[0].content as string;
      return prompt.includes("song translation and localization expert")
        ? openai([{ id: 99, translation: "invalid" }])
        : openai([{ id: 0, romanWords: ["konnichiwa"] }]);
    },
  });
  const request = input();
  request.pronunciation = true;
  const result = await service.enhanceLyrics(request);
  assert.equal(result.lines[0].translatedLyric, "");
  assert.equal(result.lines[0].romanLyric, "konnichiwa");
  assert.deepEqual(result.warnings, ["AI 歌词翻译失败"]);
});

test("无效模型响应不会缓存", async (t) => {
  const cases: Array<[string, () => Response, boolean]> = [
    ["错误行号", () => openai([{ id: 9, translation: "hello" }]), false],
    ["缺少行号", () => openai([{ translation: "hello" }]), false],
    ["错误 JSON", () => new Response("{"), false],
    ["超大响应", () => new Response("x".repeat(1024 * 1024 + 1)), false],
    ["部分发音为空", () => openai([{ id: 0, romanWords: ["konnichi", ""] }]), true],
  ];
  for (const [label, response, pronunciation] of cases) {
    await t.test(label, async (subtest) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
      subtest.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      let calls = 0;
      const service = createLyricEnhancementService({
        cacheDir: dir,
        getActiveAiModel: async () => ({
          protocol: "openai-compatible",
          baseUrl: "https://example.test/v1",
          model: "test",
          apiKey: "secret",
        }),
        fetch: async () => {
          calls++;
          return response();
        },
      });
      const request = input();
      if (pronunciation) {
        request.translate = false;
        request.pronunciation = true;
        request.lines[0].words = [
          { word: "こんにち", startTime: 0, endTime: 1 },
          { word: "は", startTime: 1, endTime: 2 },
        ];
      }
      assert.equal((await service.enhanceLyrics(request)).warnings.length, 1);
      assert.equal((await service.enhanceLyrics(request)).warnings.length, 1);
      assert.equal(calls, 2);
      assert.deepEqual(fs.readdirSync(dir), []);
    });
  }
});

test("拒绝向非回环 HTTP 地址发送密钥", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "http://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async () => {
      calls++;
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const result = await service.enhanceLyrics(input());
  assert.equal(calls, 0);
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, ["AI 歌词翻译失败"]);
});

test("本地回环地址允许使用 HTTP", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let requested = "";
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (url) => {
      requested = String(url);
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const result = await service.enhanceLyrics(input());
  assert.equal(requested, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(result.lines[0].translatedLyric, "hello");
});

test("识曲预览使用独立并发配额且不阻塞播放器增强", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待模型请求占用预期的并发槽位 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  /** 创建独立的识曲预览翻译请求 */
  const previewRequest = (versionKey: string): LyricEnhancementRequest => ({
    ...input(),
    versionKey,
  });
  /** 通过预览类别提交翻译增强 */
  const enhancePreview = (versionKey: string) =>
    service.enhanceLyrics(previewRequest(versionKey), undefined, { preview: true });
  const previews = Array.from({ length: 4 }, (_, index) => enhancePreview(`preview-${index}`));
  await waitForRequests(4);
  assert.equal(pending.length, 4);
  const queued = enhancePreview("preview-4");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 4);
  const playerRequest = input();
  playerRequest.versionKey = "player";
  const player = service.enhanceLyrics(playerRequest);
  await waitForRequests(5);
  assert.equal(pending.length, 5);
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(6);
  assert.equal(pending.length, 6);
  for (let index = 1; index < pending.length; index++) {
    pending[index]!(openai([{ id: 0, translation: "hello" }]));
  }
  const results = await Promise.all([...previews, queued, player]);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
  }
});

test("取消排队中的识曲预览任务会将其移出等待队列", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 提交带独立标识的预览翻译请求 */
  const enhancePreview = (versionKey: string, signal?: AbortSignal) =>
    service.enhanceLyrics({ ...input(), versionKey }, signal, { preview: true });
  const previews = Array.from({ length: 4 }, (_, index) => enhancePreview(`active-${index}`));
  for (let i = 0; i < 100 && pending.length < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(pending.length, 4);
  const controller = new AbortController();
  const queued = enhancePreview("cancelled", controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 4);
  controller.abort();
  const cancelled = await queued;
  assert.deepEqual(cancelled.warnings, []);
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 4);
  for (const resolve of pending.slice(1)) resolve(openai([{ id: 0, translation: "hello" }]));
  const results = await Promise.all(previews);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
  }
});

test("清缓存前进入等待的预览任务完成后不写回缓存", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 以预览类别提交指定标识的翻译请求 */
  const enhancePreview = (versionKey: string) =>
    service.enhanceLyrics({ ...input(), versionKey }, undefined, { preview: true });
  const previews = Array.from({ length: 4 }, (_, index) => enhancePreview(`active-${index}`));
  for (let i = 0; i < 100 && pending.length < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const queued = enhancePreview("queued");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 4);
  await service.clearLyricEnhancementCache();
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  for (let i = 0; i < 100 && pending.length < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(pending.length, 5);
  for (let index = 1; index < pending.length; index++) {
    pending[index]!(openai([{ id: 0, translation: "hello" }]));
  }
  const results = await Promise.all([...previews, queued]);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
  }
  assert.equal(fs.existsSync(dir), false);
});

test("预览占满并发槽位时播放器增强等待空槽而不失败", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<{ prompt: string; resolve: (response: Response) => void }> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: async (_url, options) => {
      const prompt = JSON.parse(options!.body as string).messages[0].content as string;
      return await new Promise<Response>((resolve) => {
        pending.push({ prompt, resolve });
      });
    },
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  /** 生成同时需要翻译、发音与注音的播放器请求 */
  const multiTaskRequest = (versionKey: string): LyricEnhancementRequest => ({
    ...input(),
    versionKey,
    pronunciation: true,
    pronunciationGranularity: "line",
    ruby: true,
    lines: [
      {
        ...input().lines[0],
        language: "ja",
        words: [{ word: "君", startTime: 0, endTime: 1 }],
      },
    ],
  });
  /** 按任务类型返回合法补丁 */
  const patchFor = (prompt: string): Response => {
    if (prompt.includes("song translation and localization expert")) {
      return openai([{ id: 0, translation: "hello" }]);
    }
    if (prompt.includes("Add hiragana ruby readings")) {
      return openai([{ id: 0, ruby: { "0": "きみ" } }]);
    }
    return openai([{ id: 0, romanLyric: "kimi" }]);
  };
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preview-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const oldPlayer = service.enhanceLyrics(multiTaskRequest("player-old"));
  await waitForRequests(7);
  const newPlayer = service.enhanceLyrics(multiTaskRequest("player-new"));
  await waitForRequests(8);
  assert.equal(pending.length, 8);
  const totalRequests = 10;
  for (let index = 0; index < totalRequests; index++) {
    const request = pending[index];
    assert.ok(request, `第 ${index + 1} 个模型请求未及时发出`);
    request.resolve(patchFor(request.prompt));
    await new Promise((resolve) => setImmediate(resolve));
  }
  const results = await Promise.all([...previews, oldPlayer, newPlayer]);
  for (const result of results) {
    assert.deepEqual(result.warnings, []);
  }
  assert.equal(results.at(-1)!.lines[0].translatedLyric, "hello");
  assert.equal(results.at(-1)!.lines[0].romanLyric, "kimi");
  assert.equal(pending.length, totalRequests);
});

test("排队后切换模型不会向旧模型发送歌词", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  let model = "one";
  let modelReads = 0;
  let fetchCalls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => {
      modelReads++;
      return {
        protocol: "openai-compatible",
        baseUrl: "https://example.test/v1",
        model,
        apiKey: "secret",
      };
    },
    fetch: async () => {
      fetchCalls++;
      return await new Promise<Response>((resolve) => {
        pending.push(resolve);
      });
    },
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preview-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const queued = service.enhanceLyrics({ ...input(), versionKey: "queued" }, undefined, {
    preview: true,
  });
  for (let i = 0; i < 100 && modelReads < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(pending.length, 4);
  model = "two";
  pending[0](openai([{ id: 0, translation: "hello" }]));
  for (let i = 0; i < 100 && modelReads < 6; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const result = await queued;
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, []);
  assert.equal(fetchCalls, 4);
  for (const resolve of pending.slice(1)) {
    resolve(openai([{ id: 0, translation: "hello" }]));
  }
  await Promise.all(previews);
});

test("取消等待模型配置时立即返回原歌词并忽略迟到的配置拒绝", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let rejectModel!: (reason: Error) => void;
  let modelReads = 0;
  let fetchCalls = 0;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: () => {
      modelReads++;
      return new Promise((_resolve, reject) => {
        rejectModel = reject;
      });
    },
    fetch: async () => {
      fetchCalls++;
      return openai([{ id: 0, translation: "hello" }]);
    },
  });
  const controller = new AbortController();
  const pending = service.enhanceLyrics(input(), controller.signal);
  for (let i = 0; i < 100 && modelReads === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(modelReads, 1);
  controller.abort();
  const result = await pending;
  assert.equal(result.lines[0].translatedLyric, "");
  assert.deepEqual(result.warnings, []);
  assert.equal(fetchCalls, 0);
  rejectModel(new Error("迟到的模型配置读取失败"));
  await new Promise((resolve) => setImmediate(resolve));
});

test("预览加入播放器共享任务后，播放器取消时任务转为预览类别", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const shared = { ...input(), versionKey: "shared-task" };
  const playerController = new AbortController();
  const player = service.enhanceLyrics(shared, playerController.signal);
  await waitForRequests(1);
  const preview = service.enhanceLyrics({ ...shared }, undefined, { preview: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 1);
  playerController.abort();
  const playerResult = await player;
  assert.equal(playerResult.lines[0].translatedLyric, "");
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preview-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending.length, 4);
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(5);
  for (let index = 1; index < pending.length; index++) {
    pending[index]!(openai([{ id: 0, translation: "hello" }]));
  }
  const results = await Promise.all([preview, ...previews]);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
  }
});

test("排队等待超时覆盖多次唤醒与重新入队", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const model = {
    protocol: "openai-compatible" as const,
    baseUrl: "https://example.test/v1",
    model: "test",
    apiKey: "secret",
  };
  const pending: Array<(response: Response) => void> = [];
  let modelReads = 0;
  let releaseModelRead: (() => void) | null = null;
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => {
      modelReads++;
      if (modelReads === 6) {
        return await new Promise<typeof model>((resolve) => {
          releaseModelRead = () => resolve(model);
        });
      }
      return model;
    },
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待条件满足，期间只让出微任务与事件循环且不依赖被模拟的定时器 */
  const waitUntil = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !predicate(); i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** 以预览类别提交指定标识的翻译请求 */
  const enhancePreview = (versionKey: string) =>
    service.enhanceLyrics({ ...input(), versionKey }, undefined, { preview: true });
  const previews = Array.from({ length: 4 }, (_, index) => enhancePreview(`active-${index}`));
  await waitUntil(() => pending.length >= 4);
  let queuedSettled = false;
  const queued = enhancePreview("queued").then((result) => {
    queuedSettled = true;
    return result;
  });
  await waitUntil(() => modelReads >= 5);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(20_000);
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  await waitUntil(() => modelReads >= 6);
  const blocker = enhancePreview("blocker");
  await waitUntil(() => pending.length >= 5);
  releaseModelRead!();
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  t.mock.timers.tick(10_001);
  for (let i = 0; i < 20 && !queuedSettled; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(queuedSettled, true);
  assert.deepEqual((await queued).warnings, ["AI 歌词翻译失败"]);
  for (const resolve of pending) resolve(openai([{ id: 0, translation: "hello" }]));
  await Promise.all([...previews, blocker]);
});

test("共享任务转为播放器释放预览配额时唤醒已排队预览", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `shared-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const queued = service.enhanceLyrics({ ...input(), versionKey: "queued" }, undefined, {
    preview: true,
  });
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 4);
  const player = service.enhanceLyrics({ ...input(), versionKey: "shared-0" });
  await waitForRequests(5);
  assert.equal(pending.length, 5);
  for (const resolve of pending) resolve(openai([{ id: 0, translation: "hello" }]));
  const results = await Promise.all([...previews, queued, player]);
  for (const result of results) assert.deepEqual(result.warnings, []);
});

test("共享任务降为预览超配额时中止并重新排队", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<{
    resolve: (response: Response) => void;
    signal?: AbortSignal;
  }> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: (_url, options) =>
      new Promise<Response>((resolve, reject) => {
        const signal = options?.signal as AbortSignal | undefined;
        pending.push({ resolve, signal });
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const shared = { ...input(), versionKey: "shared" };
  const playerController = new AbortController();
  const player = service.enhanceLyrics(shared, playerController.signal);
  await waitForRequests(1);
  const fills = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `fill-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(5);
  const sharedPreview = service.enhanceLyrics({ ...shared }, undefined, { preview: true });
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
  playerController.abort();
  await player;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending[0]?.signal?.aborted, true);
  assert.equal(pending.length, 5);
  pending[1]!.resolve(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(6);
  for (let index = 2; index < pending.length; index++) {
    pending[index]!.resolve(openai([{ id: 0, translation: "hello" }]));
  }
  const results = await Promise.all([sharedPreview, ...fills]);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
  }
});

test("预热类别不受预览并发上限阻挡", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preview-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const preheat = service.enhanceLyrics({ ...input(), versionKey: "preheat" }, undefined, {
    category: "preheat",
  });
  await waitForRequests(5);
  assert.equal(pending.length, 5);
  for (const resolve of pending) resolve(openai([{ id: 0, translation: "hello" }]));
  const results = await Promise.all([...previews, preheat]);
  for (const result of results) assert.deepEqual(result.warnings, []);
});

test("共享任务原创建者降级超配额后继续重新排队", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<{
    resolve: (response: Response) => void;
    signal?: AbortSignal;
  }> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: (_url, options) =>
      new Promise<Response>((resolve, reject) => {
        const signal = options?.signal as AbortSignal | undefined;
        pending.push({ resolve, signal });
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const shared = { ...input(), versionKey: "shared-creator" };
  const original = service.enhanceLyrics(shared, undefined, { preview: true });
  await waitForRequests(1);
  const playerController = new AbortController();
  const player = service.enhanceLyrics({ ...shared }, playerController.signal);
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  const fills = Array.from({ length: 3 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `fill-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const extra = service.enhanceLyrics({ ...input(), versionKey: "extra" }, undefined, {
    preview: true,
  });
  await waitForRequests(5);
  playerController.abort();
  await player;
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending[0]?.signal?.aborted, true);
  pending[1]!.resolve(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(6);
  for (let index = 2; index < pending.length; index++) {
    pending[index]!.resolve(openai([{ id: 0, translation: "hello" }]));
  }
  const results = await Promise.all([original, ...fills, extra]);
  for (const result of results) {
    assert.equal(result.lines[0].translatedLyric, "hello");
    assert.deepEqual(result.warnings, []);
  }
});

test("预览与预热共享后台配额并为播放器保留槽位", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyric-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending: Array<(response: Response) => void> = [];
  const service = createLyricEnhancementService({
    cacheDir: dir,
    getActiveAiModel: async () => ({
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      model: "test",
      apiKey: "secret",
    }),
    fetch: () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  });
  /** 等待指定数量的模型请求进入在途状态 */
  const waitForRequests = async (count: number): Promise<void> => {
    for (let i = 0; i < 100 && pending.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const previews = Array.from({ length: 4 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preview-${index}` }, undefined, {
      preview: true,
    }),
  );
  await waitForRequests(4);
  const preheats = Array.from({ length: 3 }, (_, index) =>
    service.enhanceLyrics({ ...input(), versionKey: `preheat-${index}` }, undefined, {
      category: "preheat",
    }),
  );
  await waitForRequests(5);
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 5);
  const player = service.enhanceLyrics({ ...input(), versionKey: "player-reserved" });
  await waitForRequests(6);
  assert.equal(pending.length, 6);
  pending[0]!(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(7);
  for (const resolve of pending.slice(1)) resolve(openai([{ id: 0, translation: "hello" }]));
  await waitForRequests(8);
  for (const resolve of pending.slice(7)) resolve(openai([{ id: 0, translation: "hello" }]));
  const results = await Promise.all([...previews, ...preheats, player]);
  for (const result of results) assert.deepEqual(result.warnings, []);
});
