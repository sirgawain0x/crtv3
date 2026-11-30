import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), inbox: vi.fn(), read: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), status: vi.fn(), test: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/auth/require-wallet", async (original) => ({ ...await original<typeof import("@/lib/auth/require-wallet")>(), requireWalletAuth: mocks.auth }));
vi.mock("@/lib/notifications", () => ({ notificationInbox: mocks.inbox, markNotificationRead: mocks.read, subscribePush: mocks.subscribe, unsubscribePush: mocks.unsubscribe, pushDeviceStatus: mocks.status, testPush: mocks.test }));
vi.mock("@/lib/middleware/rateLimit", () => ({ rateLimiters: { standard: mocks.limit } }));
vi.mock("@/lib/viem", () => ({ publicClient: {}, fallbackPublicClient: {} }));
vi.mock("@/lib/utils/logger", () => ({ serverLogger: { error: vi.fn() } }));
import { WalletAuthError } from "@/lib/auth/require-wallet";
import { GET, POST } from "./route";
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const endpoint = "https://fcm.googleapis.com/fcm/send/example";
function request(body?: unknown, query = "", headers = {}) {
  return new NextRequest(`https://example.com/api/notifications${query}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ address: A });
  mocks.inbox.mockResolvedValue({ notifications: [], unread: 0, publicKey: null });
  mocks.limit.mockResolvedValue(null);
});
describe("private notification API", () => {
  it.each([GET, POST])("requires wallet verification before accessing storage", async (handler) => {
    mocks.auth.mockRejectedValue(new WalletAuthError(401, "Invalid wallet signature"));
    const response = await handler(request({ action: "read", ownerId: A }));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.inbox).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("reads only the verified inbox using the deployed response shape", async () => {
    const response = await GET(request());
    expect(mocks.inbox).toHaveBeenCalledWith(A);
    expect(await response.json()).toEqual({ notifications: [], unread: 0, publicKey: null });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it.each([request(undefined, `?ownerId=${B}`), request(undefined, "", { "x-user-id": B })])("rejects forged GET ownership", async (req) => {
    expect((await GET(req)).status).toBe(403);
    expect(mocks.inbox).not.toHaveBeenCalled();
  });
  it.each(["read", "push-subscribe", "push-unsubscribe", "push-status", "push-test"])("rejects a forged owner for %s", async (action) => {
    expect((await POST(request({ action, ownerId: B, endpoint }))).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it.each([
    [{ action: "read", id: "comment-1" }, "read", "comment-1"],
    [{ action: "push-status", endpoint }, "status", endpoint],
    [{ action: "push-unsubscribe", endpoint }, "unsubscribe", endpoint],
    [{ action: "push-test", endpoint }, "test", endpoint],
    [{ action: "push-subscribe", subscription: { endpoint, keys: { auth: "a".repeat(22), p256dh: "b".repeat(87) } } }, "subscribe", { endpoint, keys: { auth: "a".repeat(22), p256dh: "b".repeat(87) } }],
  ] as const)("scopes valid actions to the verified wallet", async (body, method, value) => {
    mocks[method].mockResolvedValue({ ok: true });
    expect((await POST(request(body))).status).toBe(200);
    expect(mocks[method]).toHaveBeenCalledWith(A, value);
  });
  it("rejects invalid requests without calling notification storage", async () => {
    expect((await POST(request({ action: "push-status", endpoint: "https://localhost/private" }))).status).toBe(400);
    expect((await POST(request({ action: "unknown" }))).status).toBe(400);
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it("does not turn storage failure into an empty inbox", async () => {
    mocks.inbox.mockRejectedValue(new Error("database offline"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("database offline");
  });
});
