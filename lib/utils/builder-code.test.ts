import { describe, it, expect, vi, beforeEach } from "vitest";
import { Attribution } from "ox/erc8021";

describe("builder-code (ERC-8021)", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("generates an ERC-8021 suffix and appends it idempotently", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_BUILDER_CODE", "bc_oyl4w8ka");
    const { DATA_SUFFIX, appendBuilderCode } = await import("./builder-code");

    expect(DATA_SUFFIX).toBeDefined();
    expect(DATA_SUFFIX!.toLowerCase().endsWith("80218021802180218021802180218021")).toBe(true);

    const sampleCalldata = "0xa9059cbb0000000000000000000000000000000000000000000000000000000000000001" as const;
    const once = appendBuilderCode(sampleCalldata);
    const twice = appendBuilderCode(once);

    expect(once).not.toBe(sampleCalldata);
    expect(twice).toBe(once);
    expect(Attribution.fromData(once)?.codes).toContain("bc_oyl4w8ka");

    vi.unstubAllEnvs();
  });

  it("returns calldata unchanged when NEXT_PUBLIC_BASE_BUILDER_CODE is unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_BUILDER_CODE", "");
    const { DATA_SUFFIX, appendBuilderCode } = await import("./builder-code");

    expect(DATA_SUFFIX).toBeUndefined();
    expect(appendBuilderCode("0x1234")).toBe("0x1234");

    vi.unstubAllEnvs();
  });
});
