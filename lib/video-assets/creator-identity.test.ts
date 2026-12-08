import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/utils/linked-identity", () => ({
  isLinkedWalletCompanion: vi.fn(async (a: string, b: string) => {
    const eoa = `0x${"e".repeat(40)}`;
    const sma = `0x${"s".repeat(40)}`;
    return (
      (a.toLowerCase() === eoa && b.toLowerCase() === sma) ||
      (a.toLowerCase() === sma && b.toLowerCase() === eoa)
    );
  }),
}));

import { livepeerCreatorMatchesCaller } from "./creator-identity";

const eoa = `0x${"e".repeat(40)}`;
const sma = `0x${"s".repeat(40)}`;

describe("livepeerCreatorMatchesCaller", () => {
  it("accepts exact match", async () => {
    await expect(livepeerCreatorMatchesCaller(eoa, eoa)).resolves.toBe(true);
  });

  it("accepts linked EOA and smart account addresses", async () => {
    await expect(livepeerCreatorMatchesCaller(eoa, sma)).resolves.toBe(true);
    await expect(livepeerCreatorMatchesCaller(sma, eoa)).resolves.toBe(true);
  });

  it("rejects unrelated addresses", async () => {
    const other = `0x${"f".repeat(40)}`;
    await expect(livepeerCreatorMatchesCaller(eoa, other)).resolves.toBe(false);
  });
});