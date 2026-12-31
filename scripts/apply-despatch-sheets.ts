/**
 * Milestone 62 -- record the trips on paper despatch sheets. See lib/trips/backfill.ts.
 *
 *   npm run db:despatch-sheets                                 (preview: changes nothing)
 *   npm run db:despatch-sheets -- --apply --confirm <db-host>  (records the trips that are ready)
 *   ... --file data/despatch/other.json   --actor admin@example.com
 *
 *   ... --orders-from-invoices   M87: first make the order for invoices on the sheets that have none
 *   ... --back all               M87: these trucks are back and every shop took everything (or --back id,id)
 *   ... --settle --all-cash-spent --override "why the same administrator settles"
 *         M87: settle the trips. You confirm that all cash given was spent and none came back. It is settled in the
 *         name of the person running this, never someone else's. --leave-missing settles without the missing invoices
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

/** The same command with everything already chosen kept, ready to copy. */
const saveCommand = (host: string) => {
  const kept = process.argv.slice(2).filter((a, i, all) => a !== "--apply" && a !== "--confirm" && all[i - 1] !== "--confirm");
  return `npm run db:despatch-sheets -- ${[...kept.map((a) => (/\s/.test(a) ? `"${a}"` : a)), "--apply", "--confirm", host].join(" ")}`;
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
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To go ahead run:\n  ${saveCommand(host)}`);

    const path = arg("file") ?? DEFAULT_FILE;
    const parsed = sheetFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
    if (!parsed.success) throw new Error(`${path} has a mistake:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);

    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    const file = parsed.data;
    const back = arg("back")?.split(",").map((v) => v.trim());
    const unknown = back?.filter((b) => b !== "all" && !file.sheets.some((s) => s.id === b)) ?? [];
    if (process.argv.includes("--back") && !back?.[0]) throw new Error('Say which trucks are back: --back all, or --back followed by sheet ids.');
    if (unknown.length) throw new Error(`No sheet is called ${unknown.join(", ")}.`);
    for (const s of file.sheets) if (back?.includes("all") || back?.includes(s.id)) s.onTheRoad = false;

    const settle = process.argv.includes("--settle");
    const override = arg("override");
    if (settle && apply && !process.argv.includes("--all-cash-spent")) throw new Error("Nothing changed. Settling records the cash given as fully spent, none returned. If that is true, add --all-cash-spent; if not, settle those trips on their pages.");
    if (settle && apply && (override?.trim().length ?? 0) < 10) throw new Error(`Nothing changed. ${actor.name} records the cash and also settles, so a reason is kept: add --override "why" (10 characters or more). Or leave --settle out and let someone else settle on the trip pages.`);

    const finish = await import("@/lib/trips/backfill-finish");
    const toCreate = await finish.ordersToCreate(file);
    const wantOrders = process.argv.includes("--orders-from-invoices");
    if (toCreate.length) {
      console.log("\nINVOICES WITH NO ORDER");
      for (const o of toCreate) console.log(`  ${o.refused ? "LEFT  " : wantOrders ? "ORDER " : "COULD "} ${o.invoice} ${o.customer} ${o.total}${o.refused ? `: ${o.refused}` : o.po ? `  (PO ${o.po} is not in SalesFlow: what was short on it will not be known)` : ""}`);
      if (!wantOrders && toCreate.some((o) => !o.refused)) console.log("  To make their orders from the invoices, add --orders-from-invoices");
    }
    if (apply && wantOrders) for (const r of await finish.createSheetOrders(toCreate, { id: actor.id, role: "ADMINISTRATOR" })) {
      console.log(`  ${r.ok ? "OK    " : "FAILED"} ${r.invoice}: ${r.message}`);
      if (!r.ok) process.exitCode = 1;
    }

    const { plans, notOnAnySheet } = await planSheets(file);
    for (const p of plans) {
      const s = p.sheet;
      console.log(`\n=== ${s.id}: ${s.date} ${s.vehicle} (${p.hired ? "hired" : "company"}), ${s.driver}${s.assistant ? ` with ${s.assistant}` : ""}`);
      if (s.note) console.log(`  note: ${s.note}`);
      if (s.assignedByOffice) console.log(`  assigned by the office, not on the sheet: ${s.assignedByOffice}`);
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
      if (settle) {
        console.log("\nSETTLING (all cash given is recorded as spent, none returned)");
        for (const s of await finish.planSettlement(plans, process.argv.includes("--leave-missing"))) console.log(`  ${s.refused ? "LEFT  " : "SETTLE"} ${s.reference} ${s.sheetId}: ${s.refused ?? (s.lines.map((l) => `${l.category.toLowerCase().replace(/_/g, " ")} ${l.currency} ${l.amount}`).join(", ") || "no cash was given")}`);
        const coming = new Set(wantOrders ? toCreate.filter((o) => !o.refused).map((o) => o.invoice.replace(/\D/g, "")) : []);
        for (const p of plans.filter((x) => !x.existing && x.blockers.length === 0)) {
          const missing = finish.missingRows(p).map((l) => l.invoice).filter((n) => !coming.has(n));
          const why = p.sheet.onTheRoad ? "on the road: add --back if it is back" : missing.length && !process.argv.includes("--leave-missing") ? `still missing on it: ${missing.join(", ")}` : null;
          console.log(`  ${why ? "LEFT  " : "SETTLE"} new trip ${p.sheet.id}: ${why ?? "as soon as it is recorded"}`);
        }
      }
      console.log(`\nPreview only: nothing changed. To do it:\n  ${saveCommand(host)}`);
      return;
    }
    let results = await applySheets(plans, actor.id);
    // A lost connection: plan again from what was saved, and carry on.
    for (let again = 1; again <= 2 && results.some((r) => r.retry); again++) {
      console.log(`\nThe connection was lost. Trying again (${again} of 2)...`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const failed = new Set(results.filter((r) => r.retry).map((r) => r.sheetId));
      results = [...results.filter((r) => !r.retry), ...(await applySheets((await planSheets(file)).plans.filter((x) => failed.has(x.sheet.id)), actor.id))];
    }
    console.log(`\nDone by ${actor.name}:`);
    for (const r of results) console.log(`  ${r.ok ? "OK    " : "FAILED"} ${r.sheetId}: ${r.message}`);
    if (results.length === 0) console.log("  nothing was ready.");
    if (results.some((r) => r.retry)) console.log("  What was saved is kept. Run the same command again: it carries on and makes no second trip.");
    if (settle) {
      const list = await finish.planSettlement((await planSheets(file)).plans, process.argv.includes("--leave-missing"), true);
      console.log(`\nSettled by ${actor.name}:`);
      for (const s of list.filter((x) => x.refused)) console.log(`  LEFT   ${s.sheetId} ${s.reference}: ${s.refused}`);
      for (const r of await finish.settleSheets(list, actor.id, override)) {
        console.log(`  ${r.ok ? "OK    " : "FAILED"} ${r.sheetId}: ${r.message}`);
        if (!r.ok) process.exitCode = 1;
      }
    }
    if (results.some((r) => !r.ok)) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
