import { describe, expect, it } from "vitest";
import { canSwitchCatalogRowToBunny } from "./bunny-vod-backfill";

describe("canSwitchCatalogRowToBunny", () => {
  it("never switches a catalog row until transcoding is confirmed complete", () => {
    expect(
      canSwitchCatalogRowToBunny({ ready: false, dbUpdated: false }, { uploadOnly: false }),
    ).toBe(false);
    expect(
      canSwitchCatalogRowToBunny({ ready: true, dbUpdated: false }, { uploadOnly: true }),
    ).toBe(false);
    expect(
      canSwitchCatalogRowToBunny({ ready: true, dbUpdated: true }, { uploadOnly: false }),
    ).toBe(false);
    expect(
      canSwitchCatalogRowToBunny({ ready: true, dbUpdated: false }, { uploadOnly: false }),
    ).toBe(true);
  });
});
