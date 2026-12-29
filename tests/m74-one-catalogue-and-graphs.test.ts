import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { graphPeriod, rankCustomers, splitTrips } from "@/lib/director/graphs-core";
import { answer, askConfirm, askText, current, textIsReady } from "@/lib/ui/ask-store";
import { productRowStyle, productTint, productTintKey } from "@/lib/ui/product-tint";

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("product row colours", () => {
  it("groups products by family", () => {
    expect(productTintKey("Carrots 1Kg")).toBe("orange");
    expect(productTintKey("Lettuce Each")).toBe("green");
    expect(productTintKey("Tomatoes P/KG")).toBe("red");
    expect(productTintKey("Bananas P/KG")).toBe("yellow");
    expect(productTintKey("Beetroot 1kg")).toBe("purple");
    expect(productTintKey("Potatoes 10kg")).toBe("earth");
    expect(productTintKey("Something new")).toBe("blue");
    expect(productRowStyle("  ")).toBeUndefined();
  });
  it("keeps the text used on rows readable on every tint", () => {
    for (const name of ["Carrots", "Lettuce", "Tomatoes", "Bananas", "Beetroot", "Potatoes", "Box"]) {
      for (const ink of ["#17251E", "#3D4A42", "#5E6B63", "#24543F", "#17633D"]) expect(contrast(ink, productTint(name).row), `${ink} on ${name}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#ffffff", "#1f4d3a")).toBeGreaterThanOrEqual(7);
  });
});

describe("questions asked in the app", () => {
  it("answers in order, one at a time", async () => {
    const first = askConfirm({ title: "Delete?", confirmLabel: "Delete" });
    const second = askText({ title: "Name", confirmLabel: "Save", input: { label: "Name" } });
    const a = current()!;
    expect(a.title).toBe("Delete?");
    answer(a.id, null);
    expect(await first).toBe(false);
    const b = current()!;
    answer(b.id, "Monday");
    expect(await second).toBe("Monday");
    expect(current()).toBeNull();
    const third = askConfirm({ title: "Again?", confirmLabel: "Yes" });
    answer(current()!.id, "");
    expect(await third).toBe(true);
  });
  it("needs the text it asks for", () => {
    expect(textIsReady(undefined, "")).toBe(true);
    expect(textIsReady({ label: "Reason", minLength: 3 }, " ab ")).toBe(false);
    expect(textIsReady({ label: "Reason", minLength: 3 }, "abc")).toBe(true);
  });
  it("leaves no browser confirm or prompt window in the app", () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : []; });
    expect([...files("app"), ...files("components")].filter((f) => /window\.(confirm|prompt|alert)\(/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

describe("director graphs", () => {
  const now = new Date("2026-12-29T10:00:00Z"); // Tuesday
  it("covers the period asked for and never runs past today", () => {
    expect(graphPeriod("week", "2026-12-28", now)).toMatchObject({ dateFrom: "2026-12-28", dateTo: "2026-12-29", nextHref: null, previousHref: "/reports/director/week?week=2026-12-21" });
    expect(graphPeriod("month", "2026-11-01", now)).toMatchObject({ dateFrom: "2026-11-01", dateTo: "2026-11-30", nextHref: "/reports/director/month?week=2026-12-01" });
    expect(graphPeriod("mon", "2026-12-28", now)).toMatchObject({ dateFrom: "2026-12-28", dateTo: "2026-12-28", trendFrom: "2026-12-22", previousHref: "/reports/director/sun?week=2026-12-21", nextHref: "/reports/director/tue?week=2026-12-28" });
    expect(graphPeriod("tue", "2026-12-28", now)).toMatchObject({ label: "Today, Tue 29 Dec 2026", nextHref: null });
  });
  it("ranks customers and counts a line without a price instead of calling it zero", () => {
    const r = rankCustomers([
      { customerId: "a", name: "A", lines: [{ quantity: 2, price: 5 }, { quantity: 9, price: null }] },
      { customerId: "b", name: "B", lines: [{ quantity: 1, price: 30 }] },
      { customerId: "a", name: "A", lines: [{ quantity: 1, price: 1.5 }] },
      { customerId: "c", name: "C", lines: [{ quantity: 1, price: null }] },
    ]);
    expect(r).toEqual([{ id: "b", name: "B", orders: 1, value: 30, unpriced: 0 }, { id: "a", name: "A", orders: 2, value: 11.5, unpriced: 1 }]);
  });
  it("puts losing trips first and keeps unknown results out of the bars", () => {
    const t = (id: string, amount: number | null) => ({ id, reference: id, route: id, amount, note: "" });
    expect(splitTrips([t("a", 40), t("b", null), t("c", -5), t("d", 10)], 2)).toMatchObject({ known: [{ id: "c" }, { id: "d" }], hidden: 1, unknown: 1 });
  });
});
