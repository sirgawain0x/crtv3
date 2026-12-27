import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeFunctionData, parseUnits, stringToHex, type Abi } from "viem";
import PublicLockV15Json from "@unlock-protocol/contracts/dist/abis/PublicLock/PublicLockV15.json";
import { encodeMembershipPurchase } from "./membership-purchase";

const buyer = "0x1111111111111111111111111111111111111111";
const referrer = "0x2222222222222222222222222222222222222222";

describe("membership purchase privacy", () => {
  it.each(["10", "100", "1000"])("preserves the %s USDC tier without metadata", (amount) => {
    const price = parseUnits(amount, 6);
    const data = encodeMembershipPurchase(price, buyer, referrer);
    const decoded = decodeFunctionData({
      abi: PublicLockV15Json.abi as Abi,
      data,
    });
    expect(decoded.functionName).toBe("purchase");
    expect(decoded.args).toEqual([[price], [buyer], [referrer], [buyer], ["0x"]]);
    expect(data).not.toContain(stringToHex("synthetic@example.invalid").slice(2));
  });

  it("uses the safe encoder for the actual checkout; does not collect email", () => {
    const source = readFileSync(
      resolve(process.cwd(), "components/memberships/MembershipHome.tsx"),
      "utf-8",
    );
    expect(source).toMatch(/const purchaseData = encodeMembershipPurchase\(/);
    expect(source).toMatch(/data: appendBuilderCode\(purchaseData\)/);
    expect(source).not.toMatch(/encodeAbiParameters|setEmail|type="email"/);
  });
});
