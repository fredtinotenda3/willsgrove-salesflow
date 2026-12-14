import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("delete-lost-sales script", () => {
  const src = readFileSync("scripts/delete-lost-sales.ts", "utf8");
  it("is a dry run unless --confirm is given, and --confirm needs the exact record count", () => {
    expect(src).toMatch(/argv\.includes\("--confirm"\)/);
    expect(src).toMatch(/if \(expect !== records\)/);
  });
  it("only takes orders that have not been picked unless an order is named", () => {
    expect(src).toMatch(/NOT_PICKED = \["DRAFT", "RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED"\]/);
    expect(src).toMatch(/NOT_PICKED\.includes\(e\.status\) \|\| named\.includes\(ref\)/);
  });
  it("touches only lost sales, shortages and decisions, in one transaction", () => {
    expect(src).not.toMatch(/customerOrder\.delete|pickingSession\.delete|sapInvoice\.delete|orderLine\.delete/);
    expect(src).toMatch(/\$transaction/);
  });
});
