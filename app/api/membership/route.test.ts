import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "./route";

const { authorize, getAllMemberships, standardRateLimit } = vi.hoisted(() => ({
  authorize: vi.fn(),
  getAllMemberships: vi.fn(),
  standardRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/middleware/platformApiAccess", () => ({
  requirePlatformApiAccess: authorize,
}));
vi.mock("@/lib/middleware/rateLimit", () => ({
  rateLimiters: { standard: standardRateLimit },
}));
vi.mock("@/lib/sdk/unlock/services", () => ({
  unlockService: { getAllMemberships },
}));

it("authorizes lookup and queries sovereign memberships when lookup is enabled", async () => {
  const memberships = [
    {
      name: "Creative Creator Pass",
      address: "0xab0401164288e1f00a795cfcc5abe51c35235686",
      isValid: true,
    },
  ];
  authorize.mockResolvedValue({ allowed: true });
  getAllMemberships.mockResolvedValue(memberships);

  const request = new NextRequest("https://tv.creativeplatform.xyz/api/membership", {
    method: "POST",
    body: JSON.stringify({ address: "0x1111111111111111111111111111111111111111" }),
  });

  const response = await POST(request);

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ memberships });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(getAllMemberships).toHaveBeenCalledWith(
    "0x1111111111111111111111111111111111111111",
  );
});
