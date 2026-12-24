import { describe, expect, it } from "vitest";
import { can, RecordVisitInput } from "../src/index";

describe("core (phase 0)", () => {
  it("applies least privilege per role", () => {
    expect(can("owner", "spike:read")).toBe(true);
    expect(can("marketing", "spike:write")).toBe(false);
  });
  it("validates input with Zod", () => {
    expect(RecordVisitInput.safeParse({ page: "store" }).success).toBe(true);
    expect(RecordVisitInput.safeParse({ page: "x" }).success).toBe(false);
  });
});
