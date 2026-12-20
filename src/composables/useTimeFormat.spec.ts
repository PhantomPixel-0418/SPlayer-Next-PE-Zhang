import { describe, expect, it, vi } from "vitest";
import type { TimeFormat } from "@/types/settings";

const mocks = vi.hoisted(() => ({
  settings: { player: { timeFormat: "current-total" } },
  status: { position: 42_000, duration: 180_000 },
}));

vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => mocks.settings,
}));
vi.mock("@/stores/status", () => ({
  useStatusStore: () => mocks.status,
}));

import { formatTimePairFor, useTimeFormat } from "./useTimeFormat";

describe("时间格式读取", () => {
  it("非法值与继承键回退为已播放/总时长", () => {
    expect(formatTimePairFor("obsolete" as TimeFormat, 42_000, 180_000)).toBe("0:42 / 3:00");
    expect(formatTimePairFor("constructor" as TimeFormat, 42_000, 180_000)).toBe("0:42 / 3:00");
  });

  it("时间显示组件对非法值使用默认配置", () => {
    mocks.settings.player.timeFormat = "constructor";
    const { timeDisplay } = useTimeFormat();

    expect(timeDisplay[0].value).toBe("0:42");
    expect(timeDisplay[1].value).toBe("3:00");
  });
});
