import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CRUMB_LINKS, splitTrail, trailCrumbs } from "@/lib/ui/breadcrumbs";

const app = join(__dirname, "..", "app");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("M46 breadcrumb trails", () => {
  it("never links the section or the current page; links list pages in between", () => {
    expect(trailCrumbs(["Deliver", "Trips", "Plan trip"])).toEqual([{ label: "Deliver" }, { label: "Trips", href: "/trips" }, { label: "Plan trip" }]);
    expect(trailCrumbs(["Sell", "Orders"])).toEqual([{ label: "Sell" }, { label: "Orders" }]);
    expect(trailCrumbs(splitTrail("Insights / Reports / Management Reports / Pack"))).toEqual([
      { label: "Insights" },
      { label: "Reports", href: "/reports" },
      { label: "Management Reports", href: "/reports/management" },
      { label: "Pack" },
    ]);
    expect(trailCrumbs(["Money", "Something unknown", "Page"])[1]).toEqual({ label: "Something unknown" });
  });

  it("every crumb link opens a real page", () => {
    for (const [label, href] of Object.entries(CRUMB_LINKS)) expect(existsSync(join(app, href, "page.tsx")), label).toBe(true);
  });

  it("no page keeps the old 'Workspace /' trail, a visible milestone label or a fake 'SA' avatar", () => {
    for (const f of walk(app)) {
      const s = readFileSync(f, "utf8");
      expect(s.includes("Workspace / "), f).toBe(false);
      expect(/\((Milestone \d+[A-Z]?)\)<\/h1>/.test(s), f).toBe(false);
      expect(/>\s*SA\s*<\/div>/.test(s), f).toBe(false);
    }
  });
});
