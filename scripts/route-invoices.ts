/**
 * Milestone 75 -- verify a route's uploaded SAP invoices, link them to their orders and finish the comparison.
 * See lib/invoice-first/route-batch.ts.
 *
 *   npm run db:route-invoices                                 (preview: changes nothing)
 *   npm run db:route-invoices -- --apply --confirm <db-host>  (does it)
 *   ... --file data/despatch/other-invoices.json   --actor admin@example.com
 *
 * Quantities that are not on the invoices are recorded as "not available when invoicing" (lost sales). Safe to run
 * again: what is done is left alone.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { routeFileSchema } from "@/lib/invoice-first/route-batch-core";

const DEFAULT_FILE = "data/despatch/2026-12-28-invoices.json";
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  process.env.SALESFLOW_TX_TIMEOUT_MS ??= "300000";
  const { prisma } = await import("@/lib/prisma");
  const { applyRoute, planRoute } = await import("@/lib/invoice-first/route-batch");
  try {
    let host = "";
    try { host = new URL(process.env.DATABASE_URL ?? "").hostname; } catch { host = ""; }
    if (!host) throw new Error("DATABASE_URL is missing or not a URL.");
    const apply = process.argv.includes("--apply");
    console.log(`Target database: ${host}`);
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To go ahead run:\n  npm run db:route-invoices -- --apply --confirm ${host}`);

    const path = arg("file") ?? DEFAULT_FILE;
    const parsed = routeFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
    if (!parsed.success) throw new Error(`${path} has a mistake:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, role: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    const plan = await planRoute(parsed.data);
    console.log("\nINVOICES");
    for (const i of plan.invoices) console.log(`  ${i.action.padEnd(4)}  ${i.invoice}  ${i.customer}${i.total ? `  ${i.total}` : ""}${i.order ? `  -> ${i.order.reference}` : ""}  (${i.why})`);
    console.log("\nORDERS TO COMPARE");
    for (const o of plan.orders) {
      const p = o.preview;
      const check = [...p.extras.map((e) => `on the invoice, not on the order: ${e}`), ...p.over];
      console.log(`  ${o.reference}  ${o.customer}\n    ordered ${p.ordered}, invoices ${o.invoices.join(", ")}; ${p.shortLines} of ${o.lines} lines short, worth ${p.short}${p.unpriced ? ` (${p.unpriced} line(s) without a price not counted)` : ""}`);
      for (const x of p.paired) console.log(`    same item  ${x}`);
      for (const x of p.corrected) console.log(`    CORRECTED  ${x}`);
      for (const x of check) console.log(`    ${o.samePo && !o.keepOpen ? "NOTED     " : "TO CHECK  "} ${x}`);
      console.log(o.keepOpen ? `    STAYS OPEN: ${o.keepOpen}` : o.samePo ? "    WILL BE COMPARED: the PO number is the same on the order and the invoice. Short lines become lost sales, ready to dispatch" : check.length > 0 ? "    STAYS OPEN until the line(s) to check are settled on To compare" : "    WILL BE COMPARED: the short lines become lost sales, ready to dispatch");
    }
    if (plan.orders.length === 0) console.log("  none");
    const count = (a: string) => plan.invoices.filter((i) => i.action === a).length;
    console.log(`\nSUMMARY: ${count("LINK")} invoice(s) to verify and link, ${count("MOVE")} to move, ${count("DONE")} already verified, ${count("LEFT")} left alone.`);
    if (!apply) {
      console.log(`\nPreview only: nothing changed. To do it:\n  npm run db:route-invoices -- --apply --confirm ${host}`);
      return;
    }
    console.log(`\nWorking as ${actor.name}. This can take several minutes; do not close the window.`);
    const results = await applyRoute(plan, actor, "Not on the SAP invoice of 28 Dec 2026; confirmed not available.", (r) => console.log(`  ${r.ok ? "OK    " : "FAILED"} ${r.what}: ${r.message}`));
    if (results.length === 0) console.log("  nothing to do.");
    if (results.some((r) => !r.ok)) { console.log("\nRun the same command again: it continues where it stopped."); process.exitCode = 1; }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
