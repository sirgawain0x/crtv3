import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

vi.mock("./config", () => ({
  frameworksApiToken: () => "token",
  frameworksGraphqlUrl: () => "https://fw.example/graphql",
}));

import { frameworksGraphqlRequest } from "./frameworks-graphql";

describe("frameworksGraphqlRequest HTTP classification", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("treats 503 as transient before parsing JSON", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: async () => "<html>error</html>",
    });
    await expect(frameworksGraphqlRequest("{ __typename }")).rejects.toThrow(
      /transient.*503/,
    );
  });

  it("treats 401 as permanent", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ errors: [{ message: "Unauthorized" }] }),
    });
    await expect(frameworksGraphqlRequest("{ __typename }")).rejects.toThrow(
      /^Unauthorized$/,
    );
  });
});