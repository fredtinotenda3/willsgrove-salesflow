/**
 * Milestone 63 -- products, units, selling prices and orders as SAP invoices have them. See lib/sap-catalogue.
 *
 *   npm run db:sap-catalogue                                  (preview: changes nothing)
 *   npm run db:sap-catalogue -- --only products --apply --confirm <db-host>   (saves one part; saving needs --only)
 *   npm run db:fix-orders                                     (the orders only; add -- --apply --confirm <db-host>)
 *   npm run db:sap-catalogue -- --export                      (adds the invoices verified in SalesFlow to the two files)
 *   ... --only products|prices|orders   --list WILLSGROVE-USD   --actor admin@example.com
 *
 * Files: data/sap-catalogue/products.csv and selling-prices.csv. Safe to run again: what is already right is left alone.
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ALL, buildCatalogue, parseCatalogue, pricesCsv, productsCsv, showPrice } from "@/lib/sap-catalogue/core";

const PRODUCTS = "data/sap-catalogue/products.csv";
const PRICES = "data/sap-catalogue/selling-prices.csv";
const PARTS = ["products", "prices", "orders"];

const command = `npm run ${process.env.npm_lifecycle_event === "db:fix-orders" ? "db:fix-orders" : "db:sap-catalogue"}`;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const { prisma } = await import("@/lib/prisma");
  const s = await import("@/lib/sap-catalogue/service");
  try {
    let host = "";
    try { host = new URL(process.env.DATABASE_URL ?? "").hostname; } catch { host = ""; }
    if (!host) throw new Error("DATABASE_URL is missing or not a URL.");
    console.log(`Target database: ${host}`);
    const read = () => parseCatalogue(readFileSync(PRODUCTS, "utf8"), readFileSync(PRICES, "utf8"));

    if (process.argv.includes("--export")) {
      const base = existsSync(PRODUCTS) && existsSync(PRICES) ? read() : undefined;
      const lines = await s.loadInvoiceEvidence();
      const next = buildCatalogue(lines, base);
      writeFileSync(PRODUCTS, productsCsv(await s.fillFromSystem(next.products)));
      writeFileSync(PRICES, pricesCsv(next.prices));
      console.log(`Read ${new Set(lines.map((l) => l.invoice)).size} verified invoice(s). The files now hold ${next.products.length} products (${next.products.length - (base?.products.length ?? 0)} new) and ${next.prices.length} prices. The database was not changed.`);
      return;
    }

    const apply = process.argv.includes("--apply");
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To save, add: --confirm ${host}`);
    const only = arg("only");
    if (process.argv.includes("--only") && !PARTS.includes(only ?? "")) throw new Error(`--only takes one of: ${PARTS.join(", ")}.`);
    // M81: one part is saved at a time, so nobody changes orders while meaning to save prices.
    if (apply && !only) throw new Error(`Nothing changed. Say which part to save:\n${PARTS.map((p) => `  ${command} -- --only ${p} --apply --confirm ${host}`).join("\n")}`);
    const wants = (p: string) => !only || only === p;
    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    const cat = read();
    // Every plan is made before anything is written, so a wrong list name or file stops the whole run.
    const products = await s.planProducts(cat);
    const prices = wants("prices") ? await s.planPrices(cat, arg("list") ?? "WILLSGROVE-USD") : null;
    const ctx = wants("orders") ? await s.loadOrderContext(cat) : null;
    const orders = ctx ? await s.planOrders(cat, ctx) : [];

    if (wants("products")) {
      const added = products.filter((c) => !c.id).length;
      console.log(`\n=== PRODUCTS: ${cat.products.length} on the invoices. ${cat.products.length - added} already in the system, ${added} to add, ${products.length - added} to correct`);
      for (const c of products) {
        const what = c.id ? [c.name ? `description "${c.oldName}" -> "${c.name}"` : "", c.unit ? `unit ${c.oldUnit ?? "none"} -> ${c.unit}` : "", c.barcode ? `barcode ${c.barcode}` : "", c.group ? `item group ${c.group}` : "", c.activate ? "made active" : ""].filter(Boolean).join("; ") : `NEW, ${c.unit ?? "no unit"}`;
        console.log(`  ${c.product.code} ${c.product.description}: ${what}${c.costUnit ? `  ! its buying cost is per ${c.costUnit}: enter it per ${c.unit}` : ""}`);
      }
    }
    if (prices) {
      console.log(`\n=== SELLING PRICES (list ${prices.listCode}, used by ${prices.customers} customers): ${prices.changes.length} to change, ${prices.same} already right`);
      for (const c of prices.changes) console.log(`  ${c.row.priceFor === ALL ? "everyone" : c.row.customer}: ${c.row.code} ${c.row.description} ${c.old ? showPrice(c.old) : "no price"} -> ${showPrice(c.row.price)}${c.unlinkFrom ? ` (no longer follows ${c.unlinkFrom})` : ""}${c.problem ? `  NOT CHANGED: ${c.problem}` : ""}`);
      for (const f of prices.followersToo) console.log(`  also changes, because it follows ${f.leader}: ${f.product}`);
      const listed = new Set(cat.prices.filter((p) => p.priceFor === ALL).map((p) => p.code));
      const none = cat.products.filter((p) => !listed.has(p.code));
      if (none.length) console.log(`  No TM invoice has these, so the price for everyone is left as it is: ${none.map((p) => `${p.code} ${p.description}`).join(", ")}`);
    }
    const lines = orders.reduce((n, o) => n + o.fixes.length, 0);
    const asks = orders.reduce((n, o) => n + o.ask.length, 0);
    if (wants("orders")) {
      console.log(`\n=== ORDERS: ${orders.length} checked, ${lines} line(s) to correct on ${orders.filter((o) => o.fixes.length).length} order(s)`);
      for (const o of orders) {
        if (!o.fixes.length && !o.ask.length) continue;
        console.log(`  ${o.reference} ${o.customerName}`);
        for (const f of o.fixes) console.log(`    fix   ${f.lineNumber}. ${f.wording}: ${[f.relinkFrom !== null ? `product ${f.relinkFrom} -> ${f.code}` : "", f.unit ? `unit ${f.oldUnit} -> ${f.unit}` : "", f.price ? `price ${f.oldPrice ? showPrice(f.oldPrice) : "none"} -> ${showPrice(f.price)}` : ""].filter(Boolean).join(", ")}  [${f.proof}]`);
        for (const a of o.ask) console.log(`    check ${a.lineNumber}. ${a.wording}: ${a.why}`);
      }
      const kept = orders.reduce((n, o) => n + o.kept, 0);
      if (kept) console.log(`  ${kept} line(s) of customers other than TM keep the price on the order, which differs from the price list.`);
    }
    console.log(`\nSUMMARY: ${wants("products") ? products.length : 0} product(s), ${prices?.changes.filter((c) => !c.problem).length ?? 0} price(s), ${lines} order line(s) to correct; ${asks} order line(s) for you to check.`);
    if (!apply) {
      const save = (p: string) => `  ${command}${command.endsWith("fix-orders") ? " --" : ` -- --only ${p}`} --apply --confirm ${host}`;
      console.log(`\nPreview only: nothing changed. To save${only ? "" : " one part"}:\n${(only ? [only] : PARTS).map(save).join("\n")}`);
      return;
    }

    if (wants("products")) { await s.applyProducts(products, actor.id); console.log(`Products saved: ${products.length}.`); }
    const failed: string[] = [];
    if (prices) { const r = await s.applyPrices(prices, actor.id, (n, of) => console.log(`  saved ${n} of ${of} prices...`)); failed.push(...r.failed); console.log(`Prices saved: ${r.done}.`); }
    if (wants("orders")) { const r = await s.applyOrders(orders, cat, await s.loadOrderContext(cat), actor.id); failed.push(...r.failed); console.log(`Orders saved: ${r.lines} line(s) on ${r.orders} order(s); ${r.matched} more invoice line(s) now match their order.`); }
    if (failed.length) { console.log(`\nNOT SAVED (${failed.length}):`); for (const f of failed) console.log(`  ${f}`); process.exitCode = 1; }
    console.log(`Done by ${actor.name}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
