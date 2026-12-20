import { describe, expect, it } from "vitest";

import { computeMarkerCenter } from "./floating";

describe("刻度标记的设备像素对齐", () => {
  it("将刻度左缘对齐到设备像素", () => {
    expect(computeMarkerCenter({ percent: 50, trackWidth: 101, tickWidth: 2, dpr: 2 })).toBe(50.5);
    expect(computeMarkerCenter({ percent: 50, trackWidth: 101, tickWidth: 2, dpr: 1 })).toBe(51);
  });

  it("首尾刻度保持在轨道内", () => {
    expect(computeMarkerCenter({ percent: 0, trackWidth: 300, tickWidth: 2, dpr: 1 })).toBe(2);
    expect(computeMarkerCenter({ percent: 100, trackWidth: 300, tickWidth: 2, dpr: 1 })).toBe(300);
  });
});
