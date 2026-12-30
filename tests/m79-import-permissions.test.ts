import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Milestone 79 -- a file import changes many records at once (prices, tax rates, invoices that count as revenue), so
 * every import route names who may use it. A new import route that forgets fails here.
 */
function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routes(join(dir, e.name)) : e.name === "route.ts" ? [join(dir, e.name)] : []));
}

describe("import routes", () => {
  const imports = routes("app/api").map((f) => f.replace(/\\/g, "/")).filter((f) => /import/.test(f) && /export async function POST/.test(readFileSync(f, "utf8")));
  it("are found", () => {
    for (const path of ["tax-codes/import", "tax-codes/import/preview", "price-lists/import", "price-lists/import/preview", "invoice-reconciliation/import/preview", "invoice-reconciliation/import/confirm"]) expect(imports).toContain(`app/api/${path}/route.ts`);
  });
  it.each(imports)("%s says who may import", (file) => {
    const source = readFileSync(file, "utf8");
    const post = source.slice(source.indexOf("export async function POST"));
    // Every accepted guard is named. requireUserOrResponse() without roles means "any signed-in user", so it is not one.
    expect(post).toMatch(/requireUserOrResponse\(\[|guardPrices\([^)]*"edit"\)|await mayVerifyInvoices\(|adminMutation\(|requireManagementReportAccess\(/);
  });
});
