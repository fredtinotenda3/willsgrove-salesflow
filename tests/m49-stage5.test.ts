import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Milestone 49 (redesign Stage 5) -- static guards that keep the verification findings fixed.
 * Cost, goods cost, margin and contribution are visible only to users with the prices or management-report
 * permission. A page either refuses other roles outright, or decides per user with `canSeeCosts`.
 */
const root = join(__dirname, "..");
const app = join(root, "app");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx|ts)$/.test(p) ? [p] : [];
  });
}
const files = walk(app).map((p) => ({ path: relative(root, p), src: readFileSync(p, "utf8") }));

// Pages that refuse every role except SALES_MANAGER / ADMINISTRATOR (management-report permission).
const MANAGEMENT_ONLY = [
  "app/reports/profitability/page.tsx",
  "app/routes-costs/page.tsx",
  "app/reports/management/page.tsx",
  "app/reports/management/[reportId]/page.tsx",
  "app/reports/management/actions/page.tsx",
];

describe("M49 cost visibility", () => {
  it("every component mount or query that carries cost is decided per user", () => {
    const COST_MARKERS = [/<ContributionChart\b/, /<MoneyWarnings\b/, /<OrdersMoney\b/, /<MoneyNotes\b/, /<LineCostCells\b/, /\bloadContribution\(/];
    const offenders = files
      .filter((f) => !f.path.startsWith("app/admin/") && !f.path.startsWith("app/api/") && !MANAGEMENT_ONLY.includes(f.path))
      .filter((f) => COST_MARKERS.some((m) => m.test(f.src)))
      .filter((f) => !/canSeeCosts/.test(f.src))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it("the trips list and trip page only compute or show contribution for cost viewers", () => {
    const list = readFileSync(join(app, "trips", "page.tsx"), "utf8");
    expect(list).toMatch(/const contribution = canSeeCosts \? await loadContribution/);
    expect(list).toMatch(/\{canSeeCosts \? \(\s*<>\s*<th[^>]*>Sales<\/th>/);
    const page = readFileSync(join(app, "trips", "[id]", "page.tsx"), "utf8");
    // M89: the money is in several places on the trip page, each used once and each behind the permission.
    for (const use of ["<ContributionChart", "<MoneyWarnings", "<OrdersMoney", "<MoneyNotes", '{ label: "Goods cost"', '{ label: "Trip cost"']) expect(page.split(use), use).toHaveLength(2);
    expect(page).toMatch(/\{canSeeCosts && tripResult \? \(\s*<section[\s\S]{0,500}<ContributionChart/);
    expect(page).toMatch(/\{canSeeCosts && tripResult \? <MoneyWarnings/);
    expect(page).toMatch(/\.\.\.\(canSeeCosts\s*\? \[\{\s*key: "profit",[\s\S]{0,400}<OrdersMoney[\s\S]{0,250}<MoneyNotes/);
    expect(page).toMatch(/if \(canSeeCosts && tripResult\) \{\s*figures\.push\(\{ label: "Goods cost"/);
  });

  it("management-only pages refuse other roles on the server", () => {
    for (const p of MANAGEMENT_ONLY) {
      const src = readFileSync(join(root, p), "utf8");
      expect(/SALES_MANAGER|requireManagementReportAccess/.test(src), p).toBe(true);
    }
  });
});

describe("M49 error and not-found states", () => {
  it("has a page error boundary, a root boundary and a not-found page", () => {
    for (const f of ["error.tsx", "global-error.tsx", "not-found.tsx"]) expect(existsSync(join(app, f)), f).toBe(true);
  });
  it("never shows the raw error message to the user", () => {
    for (const f of ["error.tsx", "global-error.tsx"]) {
      const src = readFileSync(join(app, f), "utf8");
      expect(src).not.toMatch(/error\.message/);
      expect(src).toMatch(/digest/);
    }
  });
});

describe("M49 fresh installation", () => {
  it("documents the one migration that runs before its table exists", () => {
    // 20261110140630 alters SapInvoiceLine, which 20261110190000 creates; a fresh `prisma migrate deploy` stops there.
    // Applied migrations are never edited (their checksum is recorded in production); the workaround is documented.
    const doc = readFileSync(join(root, "docs", "redesign", "STAGE-5-VERIFICATION.md"), "utf8");
    expect(doc).toContain("20261110140630_add_invoice_reconciliation");
  });
});
