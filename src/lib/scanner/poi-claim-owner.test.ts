import { describe, expect, it } from "vitest";
import { isClaimOwnedByAnotherSetup } from "./poi-claim-owner";

describe("POI claim owner", () => {
  it("does not retire the same setup claimed by another browser", () => {
    expect(isClaimOwnedByAnotherSetup("setup-a", "setup-a")).toBe(false);
  });

  it("retires a different setup competing for the same consumed POI", () => {
    expect(isClaimOwnedByAnotherSetup("setup-a", "setup-b")).toBe(true);
  });

  it("does not destructively guess when a legacy claim has no owner", () => {
    expect(isClaimOwnedByAnotherSetup(null, "setup-b")).toBe(false);
  });
});
