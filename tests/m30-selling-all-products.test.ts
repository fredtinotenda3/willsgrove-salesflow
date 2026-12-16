import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pickShownEntry, sellingStateOf } from "@/lib/pricing/price-core";

const now = new Date("2026-12-16T10:00:00Z");
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const e = (id: string, from: string, to: string | null = null) => ({ id, validFrom: d(from), validTo: to ? d(to) : null });

describe("which price a product row shows", () => {
  it("is none when the product has no entry on the list", () => {
    expect(pickShownEntry([], now)).toBeNull();
  });
  it("prefers the price in force, even when an older one is also open", () => {
    const r = pickShownEntry([e("old", "2026-01-01", "2026-06-30"), e("cur", "2026-07-01"), e("next", "2027-01-01")], now);
    expect(r?.entry.id).toBe("cur");
    expect(r?.state).toBe("CURRENT");
  });
  it("falls back to the next price to start, then to the latest ended one", () => {
    expect(pickShownEntry([e("a", "2027-03-01"), e("b", "2027-01-01")], now)?.entry.id).toBe("b");
    const ended = pickShownEntry([e("x", "2025-01-01", "2025-12-31"), e("y", "2026-01-01", "2026-03-31")], now);
    expect(ended?.entry.id).toBe("y");
    expect(ended?.state).toBe("ENDED");
  });
  it("classifies an entry by its dates", () => {
    expect(sellingStateOf(d("2027-01-01"), null, now)).toBe("FUTURE");
    expect(sellingStateOf(d("2026-01-01"), d("2026-02-01"), now)).toBe("ENDED");
    expect(sellingStateOf(d("2026-01-01"), null, now)).toBe("CURRENT");
  });
});

describe("the Selling tab lists the product catalogue", () => {
  const svc = readFileSync("lib/pricing/price-admin.ts", "utf8");
  const client = readFileSync("app/prices/prices-client.tsx", "utf8");
  const route = readFileSync("app/api/prices/selling/route.ts", "utf8");
  it("defaults to the product view and reads the unit from the product", () => {
    expect(svc).toMatch(/if \(!args\.filter \|\| args\.filter === "products"\) return listSellingProducts/);
    expect(svc).toMatch(/unit: p\.unitOfMeasure/);
    expect(route).toMatch(/: "products"/);
    expect(client).toMatch(/useState<SellingFilter>\("products"\)/);
  });
  it("uses the same product scope as the Buying tab (active, not demo, name or code search)", () => {
    const fn = svc.slice(svc.indexOf("async function listSellingProducts"));
    expect(fn).toMatch(/status: "ACTIVE",\s*isDemo: false/);
    expect(fn).toMatch(/itemName: \{ contains: q, mode: "insensitive" \}/);
    expect(fn).toMatch(/sapItemCode: \{ contains: q, mode: "insensitive" \}/);
  });
  it("offers Add price for a product with no price and keeps 10 rows a page", () => {
    expect(client).toMatch(/Add price<\/Button>|<Plus size=\{13\} \/> Add price/);
    expect(svc).toMatch(/take: PRICES_PAGE_SIZE/);
  });
  it("sends no price-cost data (selling tab only reads selling prices)", () => {
    const fn = svc.slice(svc.indexOf("async function listSellingProducts"), svc.indexOf("type TxClient"));
    expect(fn).not.toMatch(/costs/);
  });
});

describe("the Buying tab lists the same catalogue", () => {
  const svc = readFileSync("lib/pricing/price-admin.ts", "utf8");
  it("shows every active product by default; 'missing' still narrows to sold-before products with no cost", () => {
    const fn = svc.slice(svc.indexOf("export async function listBuyingCosts"), svc.indexOf("export async function getCostHistory"));
    expect(fn).toMatch(/: \{ status: "ACTIVE", isDemo: false \};/);
    expect(fn).toMatch(/orderLines: \{ some: \{\} \}, costs: \{ none/);
    expect(fn).not.toMatch(/costs: \{ some: \{ currency: COST_CURRENCY \} \} \}, \{ orderLines/);
  });
});
