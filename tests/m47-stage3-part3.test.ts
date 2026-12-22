import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_SECTIONS, PRICING_TABS, activeHref } from "@/lib/ui/navigation";

const app = join(__dirname, "..", "app");

describe("M47 pricing in one place", () => {
  it("every pricing tab is a real page, and each pricing page shows the tab bar", () => {
    for (const t of PRICING_TABS) {
      expect(existsSync(join(app, t.href, "page.tsx")), t.href).toBe(true);
      const src = readFileSync(join(app, t.href, "page.tsx"), "utf8");
      expect(src).toContain(`<SectionTabs tabs={PRICING_TABS} current="${t.href}"`);
    }
  });
  it("keeps only Prices and Price lists in the sidebar; the tabbed pages light Price lists", () => {
    const hrefs = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs).toContain("/prices");
    expect(hrefs).toContain("/price-lists");
    expect(hrefs).not.toContain("/price-lists/customers");
    expect(hrefs).not.toContain("/price-lists/import");
    expect(activeHref("/price-lists/import")).toBe("/price-lists");
  });
});

describe("M47 wording", () => {
  it("names the new-order page as the sidebar does", () => {
    const src = readFileSync(join(app, "orders", "new", "page.tsx"), "utf8");
    expect(src).toContain('<Trail parts={["Sell", "Orders", "New order"]} />');
    expect(src).not.toContain("Receive New Order");
  });
  it("labels each claim exposure by its basis", () => {
    const src = readFileSync(join(app, "invoice-claims", "dashboard", "page.tsx"), "utf8");
    expect(src).toContain("Potential (pending)");
    expect(src).toContain("Approved (not yet credited)");
    expect(src).toContain("Credited in SAP (actual)");
  });
  it("gives picking controls a 44px touch target on coarse pointers", () => {
    const src = readFileSync(join(app, "fulfilment", "[id]", "picking-panel.tsx"), "utf8");
    expect(src).toMatch(/const XL_INPUT = "h-8 pointer-coarse:h-11/);
    expect((src.match(/pointer-coarse:min-h-11/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
});
