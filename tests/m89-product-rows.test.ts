import { describe, expect, it } from "vitest";
import { buildInsight, type InsightOrderInput } from "@/lib/insights/core";
import { productRows } from "@/lib/insights/product-rows";

/** Milestone 89: the products table says the same as the order-to-invoice chart. */
const line = (product: string, unit: string, ordered: string, invoiced: string, orderPrice: string, invoicedValue: string, invoiceUnits = [unit]) => ({ product, unit, ordered, invoiced, orderPrice, invoicedValue, invoiceUnits, reason: null });
const order = (lines: unknown[], extras: unknown[] = []) => ({ orderId: "o", reference: "ORD", customerId: "c", customerName: "Shop", customerPoReference: null, invoiceNumbers: ["1"], invoiceDate: "2026-12-28", stage: "ON_TRIP", trip: null, compared: true, lines, extras }) as unknown as InsightOrderInput;

const { summary } = buildInsight([
  order(
    [line("Broccoli", "KG", "10", "6", "3", "12"), line("Carrots", "PKT", "100", "0", "1.15", "0"), line("Apples", "kg", "1000", "999", "2", "1998"), line("Eggs", "EA", "12", "1", "1", "12", ["TRAY"])],
    [{ product: "Lemons", unit: "KG", quantity: "20", value: "34" }],
  ),
  order([line("Apples", "KG", "1", "1", "2", "2")]),
]);
const rows = productRows(summary);
const row = (p: string) => rows.find((r) => r.product === p)!;

describe("M89 product rows", () => {
  it("adds up to the chart, reason by reason and in total", () => {
    const cents = (v: string) => Math.round(Number(v) * 100);
    for (const step of summary.bridge) expect(rows.reduce((t, r) => t + cents(r.reasons[step.key] ?? "0"), 0)).toBe(cents(step.amount));
    expect(rows.reduce((t, r) => t + cents(r.difference), 0)).toBe(cents(summary.variance));
  });
  it("lists a product that is both short and at another price under both reasons", () => {
    expect(row("Broccoli").reasons).toEqual({ short: "-12.00", price: "-6.00" });
  });
  it("joins units written in another case, and never rounds a small shortage up to 100%", () => {
    expect(rows.filter((r) => r.product === "Apples")).toHaveLength(1);
    expect([row("Apples").suppliedPercent, row("Apples").reasons.short]).toEqual([99, "-2.00"]);
  });
  it("shows no share when nothing was ordered or the unit differs", () => {
    expect([row("Lemons").suppliedPercent, row("Eggs").suppliedPercent, row("Carrots").suppliedPercent]).toEqual([null, null, 0]);
  });
  it("puts the biggest money first", () => expect(rows[0]!.product).toBe("Carrots"));
});
