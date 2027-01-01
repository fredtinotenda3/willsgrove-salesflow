import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { buildOrderReport, NOBODY, type ReportLine } from "@/lib/insights/report-core";
import { parseReportFilters } from "@/lib/insights/report";
import { orderReportSheets } from "@/lib/insights/sheets";
import { OLD_PAGES } from "@/lib/reports/old-pages";

/** Milestone 97 -- six reports, no dead link, and old addresses that still lead somewhere. */
const root = join(__dirname, "..");
const app = join(root, "app");

/** The page a path opens, with [param] folders matching any one part. */
function opens(path: string): boolean {
  const walk = (dir: string, parts: string[]): boolean => {
    const folders = readdirSync(dir).filter((d) => statSync(join(dir, d)).isDirectory());
    if (parts.length === 0) return existsSync(join(dir, "page.tsx")) || existsSync(join(dir, "route.ts")) || folders.some((d) => d.startsWith("(") && walk(join(dir, d), []));
    const [first, ...rest] = parts;
    return folders.some((d) => (d === first || (d.startsWith("[") && !d.startsWith("[..."))) ? walk(join(dir, d), rest) : d.startsWith("(") ? walk(join(dir, d), parts) : false);
  };
  return walk(app, path.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean));
}
const sources = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(p) ? [p] : []; });

describe("old addresses", () => {
  it("each opens a page that exists, and stands for one that is gone", () => {
    for (const p of OLD_PAGES) {
      expect(opens(p.destination), p.destination).toBe(true);
      const source = p.source.replace("/:path*", "");
      expect(existsSync(join(app, source, "page.tsx")), `${source} still has a page, which the redirect hides`).toBe(false);
    }
  });
  it("names no address twice, so that none is out of reach", () => {
    const keys = OLD_PAGES.map((p) => `${p.source}|${p.has?.map((h) => h.value).join() ?? ""}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("reads the dates and filters of old links", () => {
    const old: Record<string, string> = { dateFrom: "2026-12-01", dateTo: "2026-12-10", customerId: "ckl1234567890abcdefghijkl" };
    expect(parseReportFilters((k) => old[k], new Date("2026-12-20T10:00:00Z"))).toMatchObject({ from: "2026-12-01", to: "2026-12-10", customerId: old.customerId });
  });
});

describe("links in the app", () => {
  it("none written in full leads to a page that does not exist, or to one that was merged", () => {
    const merged = new Set(OLD_PAGES.map((p) => p.source.replace("/:path*", "")));
    const wrong: string[] = [];
    for (const file of [...sources(app), ...sources(join(root, "lib")), ...sources(join(root, "components"))]) {
      if (file.endsWith("old-pages.ts")) continue;
      for (const m of readFileSync(file, "utf8").matchAll(/(?:href|actionHref|Href)(?:=|: ?)\{?"(\/[^"]*)"/g)) {
        const path = m[1]!.split("?")[0]!.split("#")[0]!;
        if (path.startsWith("/api/")) continue;
        if (!opens(path) || merged.has(path)) wrong.push(`${relative(root, file)}: ${m[1]}`);
      }
    }
    expect(wrong).toEqual([]);
  });
  it("draws every chart with one library", () => {
    const engine = readFileSync(join(root, "components", "charts", "echarts", "engine.ts"), "utf8");
    // A series of a type that is not registered draws nothing and gives no error.
    for (const file of sources(join(root, "components", "charts"))) for (const m of readFileSync(file, "utf8").matchAll(/type: "(bar|line|pie|scatter|heatmap)"/g)) expect(engine, `${relative(root, file)}: ${m[1]}`).toContain(`${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}Chart`);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies).not.toHaveProperty("recharts");
  });
});

describe("salespeople", () => {
  const line = (over: Partial<ReportLine>): ReportLine => ({ orderId: "o1", reference: "ORD-1", po: null, day: "2026-12-02", customerId: "c", customer: "Shop", compared: true, invoices: [], productId: "p", product: "Kale", unit: "KG", ordered: "10", price: "2", invoiced: "10", invoicedValue: "20", sameUnit: true, lost: "0", note: null, ...over });
  const f = { from: "2026-12-01", to: "2026-12-14", currency: "USD" };
  const r = buildOrderReport([line({ salesperson: { id: "u1", name: "Rudo" } }), line({ orderId: "o2", salesperson: { id: "u1", name: "Rudo" }, invoiced: "5", invoicedValue: "10", lost: "10" }), line({ orderId: "o3", ordered: "30", salesperson: null, invoiced: "30", invoicedValue: "60" })], [], f);
  it("adds up to the whole, and credits an order without a name to nobody", () => {
    expect(r.salespeople.map((s) => [s.key, s.orders, s.ordered, s.lost])).toEqual([[NOBODY, 1, 60, 0], ["u1", 2, 40, 10]]);
    expect(r.salespeople.reduce((s, x) => s + x.ordered, 0)).toBe(r.totals.ordered);
  });
  it("are in the file of a manager only", () => {
    expect(orderReportSheets(r, f).map((s) => s.title)).not.toContain("Salespeople");
    const revenue = { customers: [], lines: [] } as unknown as Parameters<typeof orderReportSheets>[2];
    expect(orderReportSheets(r, f, revenue).map((s) => s.title)).toEqual(expect.arrayContaining(["Salespeople", "SAP invoices by customer", "SAP invoice lines"]));
  });
});
