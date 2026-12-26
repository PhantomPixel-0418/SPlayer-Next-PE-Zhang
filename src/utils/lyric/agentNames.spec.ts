import { describe, expect, it } from "vitest";

import { formatAgentNames } from "./agentNames";

describe("演唱者名称组合", () => {
  it("按逗号与 & 组合多个名称", () => {
    expect(formatAgentNames([])).toBe("");
    expect(formatAgentNames(["Mio"])).toBe("Mio");
    expect(formatAgentNames(["Mio", "Kei"])).toBe("Mio & Kei");
    expect(formatAgentNames(["Mio", "Kei", "Ren"])).toBe("Mio, Kei & Ren");
  });

  it("去除空白和重复名称", () => {
    expect(formatAgentNames([" Mio ", "", "Mio", " Kei "])).toBe("Mio & Kei");
  });
});
