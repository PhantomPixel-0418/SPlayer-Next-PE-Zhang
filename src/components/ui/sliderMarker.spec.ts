import { describe, expect, it } from "vitest";

import { computeMarkerCenter } from "./sliderMarker";

describe("刻度标记的设备像素对齐", () => {
  it("将刻度左缘对齐到设备像素", () => {
    expect(computeMarkerCenter({ percent: 50, trackWidth: 101, tickWidth: 2, dpr: 2 })).toBe(50.5);
    expect(computeMarkerCenter({ percent: 50, trackWidth: 101, tickWidth: 2, dpr: 1 })).toBe(51);
  });

  it("首尾刻度保持在轨道内", () => {
    const first = computeMarkerCenter({ percent: 0, trackWidth: 300, tickWidth: 2, dpr: 1 });
    const last = computeMarkerCenter({ percent: 100, trackWidth: 300, tickWidth: 2, dpr: 1 });

    expect(first).toBe(2);
    expect(first - 1).toBeGreaterThanOrEqual(1);
    expect(last).toBe(298);
    expect(last + 1).toBeLessThanOrEqual(299);
  });

  it("边界刻度仍对齐设备像素", () => {
    const first = computeMarkerCenter({ percent: 0, trackWidth: 300, tickWidth: 2, dpr: 1.25 });
    const last = computeMarkerCenter({ percent: 100, trackWidth: 300, tickWidth: 2, dpr: 1.25 });

    expect((first - 1) * 1.25).toBe(Math.round((first - 1) * 1.25));
    expect((last - 1) * 1.25).toBe(Math.round((last - 1) * 1.25));
    expect(first - 1).toBeGreaterThanOrEqual(1);
    expect(last + 1).toBeLessThanOrEqual(299);
  });
});
