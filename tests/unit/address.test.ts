import { describe, expect, it } from "vitest";
import { addressLineProblem } from "../../src/shared/address";

describe("addressLineProblem", () => {
  it("accepts ordinary Indian address lines", () => {
    for (const line of ["Flat 12, Shanti Apartments, MG Road", "H.No. 1-2-345/A, Banjara Hills", "Plot 7, Sector 20, near 144003 bus stop", "Shop 3, Phase 2, 9876543210"]) {
      expect(addressLineProblem(line, "144003")).toBeNull();
    }
  });

  it("refuses a foreign address pasted in by autofill", () => {
    expect(addressLineProblem("20 Cooper Square 20 Cooper Square, New York, NY 10003, USA, Country/region", "144003")).toMatch(/outside India/);
    expect(addressLineProblem("1600 Amphitheatre Pkwy, Mountain View, CA 94043", "560001")).toMatch(/outside India/);
  });

  it("refuses a PIN code in the line that differs from the PIN code field", () => {
    expect(addressLineProblem("12 MG Road, Bengaluru 560001", "144003")).toBe("The address has PIN code 560001, but the PIN code field says 144003. Make them match.");
    expect(addressLineProblem("12 MG Road, Bengaluru 560001", "560001")).toBeNull();
  });
});
