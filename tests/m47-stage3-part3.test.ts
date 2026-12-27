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
  it("keeps only Prices in the sidebar; the other pricing pages are its tabs", () => {
    const hrefs = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs).toContain("/prices");
    expect(hrefs).not.toContain("/price-lists");
    expect(hrefs).not.toContain("/price-lists/customers");
    expect(hrefs).not.toContain("/price-lists/import");
    expect(activeHref("/price-lists/import")).toBe("/more");
  });
});

describe("M47 wording", () => {
  it("names the new-order page as the sidebar does", () => {
    const src = readFileSync(join(app, "orders", "new", "page.tsx"), "utf8");
    expect(src).toContain('<Trail parts={["Receive", "Orders", "New order"]} />');
    expect(src).not.toContain("Receive New Order");
  });
  it("labels each claim exposure by its basis", () => {
    const src = readFileSync(join(app, "invoice-claims", "dashboard", "page.tsx"), "utf8");
    expect(src).toContain("Potential (pending)");
    expect(src).toContain("Approved (not yet credited)");
    expect(src).toContain("Credited in SAP (actual)");
  });
  it("M67: has no picking screen or picking API left", () => {
    expect(existsSync(join(app, "fulfilment", "[id]", "picking-panel.tsx"))).toBe(false);
    expect(existsSync(join(app, "api", "orders", "[id]", "picking"))).toBe(false);
  });
});
