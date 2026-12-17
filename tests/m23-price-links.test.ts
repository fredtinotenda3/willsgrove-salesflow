import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkProblem, mirroredEntries, type LinkSide } from "@/lib/pricing/price-link-core";

const side = (over: Partial<LinkSide> & { id: string; name: string }): LinkSide => ({ unit: "KG", active: true, follows: null, followers: 0, ...over });

describe("Same price as -- link rules", () => {
  const c1 = side({ id: "c1", name: "Apples R/Gala C1 Per Kg" });
  const oneKg = side({ id: "k1", name: "Apples R/Gala 1Kg" });

  it("allows two active products sold in the same unit", () => {
    expect(linkProblem(oneKg, c1)).toBeNull();
  });
  it("allows a product with no unit yet", () => {
    expect(linkProblem(side({ id: "x", name: "New item", unit: null }), c1)).toBeNull();
  });
  it("refuses a product following itself", () => {
    expect(linkProblem(c1, c1)).toMatch(/own price/);
  });
  it("refuses different units (a per-KG price on a BOX item would be a wrong price)", () => {
    expect(linkProblem(side({ id: "b", name: "Apples R/Gala Jumbo Box", unit: "BOX" }), c1)).toMatch(/per BOX.*per KG/);
  });
  it("compares units without caring about case or spaces", () => {
    expect(linkProblem(side({ id: "k", name: "K", unit: " kg " }), c1)).toBeNull();
  });
  it("one level only: cannot follow a product that itself follows another", () => {
    expect(linkProblem(oneKg, side({ id: "r", name: "Apple Royal Gala Per Kg", follows: "Apples R/Gala C1 Per Kg" }))).toMatch(/Link to Apples R\/Gala C1 Per Kg instead/);
  });
  it("one level only: a product others follow cannot become a follower", () => {
    expect(linkProblem(side({ id: "c1", name: "Apples R/Gala C1 Per Kg", followers: 2 }), side({ id: "z", name: "Other" }))).toMatch(/2 products already follow/);
  });
  it("refuses inactive products", () => {
    expect(linkProblem(side({ id: "i", name: "Old item", active: false }), c1)).toMatch(/not an active product/);
    expect(linkProblem(oneKg, side({ id: "i", name: "Old leader", active: false }))).toMatch(/not an active product/);
  });
});

describe("Same price as -- copies", () => {
  it("copies every leader entry, history included, under the follower's own product and SAP code", () => {
    const a = new Date("2026-12-01T00:00:00Z");
    const b = new Date("2026-12-15T23:59:59Z");
    const c = new Date("2026-12-16T00:00:00Z");
    const copies = mirroredEntries([{ unitPrice: "1.8000", validFrom: a, validTo: b }, { unitPrice: "2.0000", validFrom: c, validTo: null }], { priceListId: "pl", productId: "k1", sapItemCode: "0651" });
    expect(copies).toEqual([
      { priceListId: "pl", productId: "k1", sapItemCodeSnapshot: "0651", unitPrice: "1.8000", validFrom: a, validTo: b, isDemo: false, source: "LINKED" },
      { priceListId: "pl", productId: "k1", sapItemCodeSnapshot: "0651", unitPrice: "2.0000", validFrom: c, validTo: null, isDemo: false, source: "LINKED" },
    ]);
  });
  it("a leader with no price leaves the follower with no price", () => {
    expect(mirroredEntries([], { priceListId: "pl", productId: "k1", sapItemCode: "0651" })).toEqual([]);
  });
});

/**
 * Every place that writes a selling price must re-copy linked prices in the
 * same transaction, or a follower silently keeps an old price. This fails the
 * build if a write path is added or changed without it.
 */
describe("Same price as -- every selling-price write path keeps links in step", () => {
  const files = ["lib/pricing/price-admin.ts", "lib/admin/catalogue-admin.ts", "lib/price-list-queries.ts", "lib/price-list-import.ts", "scripts/reset-selling-prices.ts"];
  for (const file of files) {
    it(`${file} calls syncLinkedPrices after writing prices`, () => {
      const src = readFileSync(file, "utf8");
      const writes = (src.match(/priceListEntry\.(create|createMany|update|delete|deleteMany)\(/g) ?? []).length;
      const syncs = (src.match(/syncLinkedPrices\(/g) ?? []).length;
      expect(writes).toBeGreaterThan(0);
      expect(syncs).toBeGreaterThan(0);
    });
  }
  it("price-admin re-syncs once per write function (add, fix, change, end, remove, and the M31 price-book import)", () => {
    const src = readFileSync("lib/pricing/price-admin.ts", "utf8");
    expect((src.match(/await syncLinkedPrices\(/g) ?? []).length).toBe(6);
    expect((src.match(/followerMessage\(/g) ?? []).length).toBe(4);
  });
  it("no other file writes selling prices without being in the list above", () => {
    // Writers known to keep links in step, plus the demo/reset tools that wipe whole tables.
    const allowed = new Set([...files, "lib/pricing/price-links.ts", "lib/db-reset-operations.ts", "scripts/remove-demo-data.ts", "scripts/fresh-start.ts"]);
    // Plain Node walk (no grep), so it runs the same on Windows and Linux.
    const write = /priceListEntry\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/;
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const path = join(dir, d.name);
        if (d.isDirectory()) return d.name === "node_modules" || d.name.startsWith(".") ? [] : walk(path);
        return /\.(ts|tsx)$/.test(d.name) ? [path.split("\\").join("/")] : [];
      });
    const hits = ["lib", "app", "scripts"].flatMap(walk).filter((f) => write.test(readFileSync(f, "utf8")));
    const unexpected = hits.filter((f) => !allowed.has(f) && !f.startsWith("lib/demo") && !f.includes("seed"));
    expect(unexpected).toEqual([]);
  });
});
