import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseKeepList } from "@/lib/reset/keep-orders";

/** Milestone 73 -- a slip in the keep list must stop the deletion, not widen it. */
describe("keep list", () => {
  it("reads the given list of 19 orders", () => expect(parseKeepList(readFileSync("scripts/data/keep-orders-2026-12-28.txt", "utf8"))).toHaveLength(19));
  it("ignores comments, blank lines, Windows line ends and letter case", () => expect(parseKeepList("# x\r\n\r\nord-20261228-c897a9c8 # Nyaradzo\r\n")).toEqual(["ORD-20261228-C897A9C8"]));
  it("refuses a typo, a repeat and an empty list", () => {
    expect(() => parseKeepList("ORD-20261228-C897A9C")).toThrow(/Not an order reference/);
    expect(() => parseKeepList("ORD-20261228-C897A9C8\nORD-20261228-C897A9C8")).toThrow(/twice/);
    expect(() => parseKeepList("# nothing\n")).toThrow(/empty/);
  });
});
