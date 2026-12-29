/**
 * Milestone 62 -- record the trips on paper despatch sheets. See lib/trips/backfill.ts.
 *
 *   npm run db:despatch-sheets                                 (preview: changes nothing)
 *   npm run db:despatch-sheets -- --apply --confirm <db-host>  (records the trips that are ready)
 *   ... --file data/despatch/other.json   --actor admin@example.com
 *
 * Run it again after uploading and comparing more invoices: what is already recorded is left alone.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { sheetFileSchema } from "@/lib/trips/backfill-core";

const DEFAULT_FILE = "data/despatch/2026-12-22-to-25.json";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  process.env.SALESFLOW_TX_TIMEOUT_MS ??= "300000"; // an office PC is far from the database (lib/orders.ts)
  const { prisma } = await import("@/lib/prisma");
  const { applySheets, planSheets } = await import("@/lib/trips/backfill");
  try {
    let host = "";
    try { host = new URL(process.env.DATABASE_URL ?? "").hostname; } catch { host = ""; }
    if (!host) throw new Error("DATABASE_URL is missing or not a URL.");
    const apply = process.argv.includes("--apply");
    console.log(`Target database: ${host}`);
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To go ahead run:\n  npm run db:despatch-sheets -- --apply --confirm ${host}`);

    const path = arg("file") ?? DEFAULT_FILE;
    const parsed = sheetFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
    if (!parsed.success) throw new Error(`${path} has a mistake:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);

    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    const { plans, notOnAnySheet } = await planSheets(parsed.data);
    for (const p of plans) {
      const s = p.sheet;
      console.log(`\n=== ${s.id}: ${s.date} ${s.vehicle} (${p.hired ? "hired" : "company"}), ${s.driver}${s.assistant ? ` with ${s.assistant}` : ""}`);
      if (s.note) console.log(`  note: ${s.note}`);
      if (p.existing) console.log(`  trip already recorded: ${p.existing.reference} (${p.existing.status})`);
      for (const o of p.orders) console.log(`  ready   ${o.invoices.join(", ")} -> ${o.reference} (left ${o.left}, delivered ${o.delivered})`);
      for (const l of p.left) console.log(`  left    ${l.invoice} ${l.customer}: ${l.reason}`);
      if (p.costs && p.orders.length > 0) {
        console.log(`  costs (USD), route ${p.costs.routes.join(" + ") || "none"}:`);
        if (p.costs.hire) console.log(`    truck hire ${p.costs.hire}`);
        for (const c of p.costs.cash) console.log(`    ${c.purpose.toLowerCase().replace(/_/g, " ")} ${c.amount} to ${c.to} [${c.basis}]`);
        for (const m of p.costs.missing) console.log(`    ! ${m}`);
      }
      if (p.addVehicle && p.orders.length) console.log(`  will add vehicle ${s.vehicle}`);
      for (const c of p.orders.length ? p.crewToAdd : []) console.log(`  will add ${c.role === "DRIVER" ? "driver" : "assistant"} ${c.name}`);
      console.log(p.blockers.length ? `  NOT RECORDED: ${p.blockers.join("; ")}` : s.onTheRoad ? (p.existing ? "  WILL ADD the ready orders to that trip: on the road, not delivered" : "  WILL RECORD this trip: departed, on the road, not delivered") : p.existing ? "  WILL FINISH that trip with the ready orders: delivered and returned" : "  WILL RECORD this trip: departed, delivered in full, returned");
    }
    if (notOnAnySheet.length) {
      console.log(`\nInvoices in the system that are on none of these sheets (${notOnAnySheet.length}): no trip is recorded for them.`);
      for (const n of notOnAnySheet) console.log(`  ${n.invoice}${n.order ? ` -> ${n.order}` : ""}`);
    }
    const reasons = plans.flatMap((p) => p.left.map((l) => l.reason));
    const count = (start: string) => reasons.filter((r) => r.startsWith(start)).length;
    console.log(`\nSUMMARY: ${plans.reduce((n, p) => n + p.orders.length, 0)} order(s) ready; ${count("not in the system")} invoice(s) not uploaded; ${count("uploaded but not verified")} uploaded and waiting to be verified; ${count("held:")} held.`);
    if (!apply) {
      console.log(`\nPreview only: nothing changed. To record the ready trips:\n  npm run db:despatch-sheets -- --apply --confirm ${host}`);
      return;
    }
    const results = await applySheets(plans, actor.id);
    console.log(`\nDone by ${actor.name}:`);
    for (const r of results) console.log(`  ${r.ok ? "OK    " : "FAILED"} ${r.sheetId}: ${r.message}`);
    if (results.length === 0) console.log("  nothing was ready.");
    if (results.some((r) => !r.ok)) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
