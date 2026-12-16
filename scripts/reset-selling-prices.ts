/**
 * Resets ALL selling prices to one price book that every customer uses.
 *
 *   DRY RUN (default -- changes nothing, writes the review file):
 *     npm run db:reset-selling-prices
 *   SAVE:
 *     npm run db:reset-selling-prices -- --confirm
 *
 *   Options:
 *     --file <xlsx|csv>     the price book (default business-data/prices/willsgroove_price_book.xlsx)
 *     --map <csv>           reviewed SHEET_NAME,PRODUCT_CODE list; repeat for several files.
 *                           Default: willsgrove-selling-map.csv and willsgrove-selling-map2.csv in business-data/prices
 *     --list-code CODE      the one selling list (default WILLSGROVE-USD; created, USD, if missing)
 *     --list-name "Name"    (default "Willsgrove selling price book")
 *     --from 2026-12-16     date the prices apply from (default: today, Harare)
 *     --out <dir>           where the backup and review files go (default business-data/prices)
 *
 * What --confirm does, in ONE database transaction (all or nothing):
 *   1. Backs up every current selling price and customer-specific price to a CSV file.
 *   2. Deletes every selling price on every (non-demo) price list.
 *   3. Deletes every customer-specific price override (they would otherwise beat the book).
 *   4. Adds the price book's prices to the one list.
 *   5. Points every (non-demo) customer at that list.
 *   6. Marks every other (non-demo) price list INACTIVE so it cannot be assigned again by mistake.
 *   7. Writes one audit event with the counts.
 *
 * Not touched: orders. Each order line keeps the price it was created with,
 * so existing orders, invoices and trip figures do not change. Buying costs
 * are not touched either.
 *
 * Rows loaded: those the matcher is certain of plus those in the reviewed map
 * files. Rows with a 0 / 0.001 placeholder price are never loaded. Everything
 * else is written to selling-reset-needs-review.csv: add those on the Prices
 * screen (Selling tab, list WILLSGROVE-USD) after the reset.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { prisma } from "@/lib/prisma";
import { businessToday, isRealDate, planSheet } from "@/lib/pricing/price-admin";
import { validateUnitPrice } from "@/lib/pricing/price-core";
import { readPriceSheet } from "@/lib/pricing/sheet-file";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { parseMapRecords, selectResetRows, type ResetLoadRow } from "@/lib/pricing/selling-reset-core";
import { syncLinkedPrices } from "@/lib/pricing/price-links";

const PRICES_DIR = "business-data/prices";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => { if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}
const csv = (cells: (string | number | null | undefined)[]) => cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");
/** Same instant the Prices screen stores for a "valid from" day (lib/pricing/price-admin.ts dayStart). */
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

async function main() {
  const confirm = process.argv.includes("--confirm");
  const file = arg("file") ?? join(PRICES_DIR, "willsgroove_price_book.xlsx");
  const mapFiles = args("map").length > 0 ? args("map") : [join(PRICES_DIR, "willsgrove-selling-map.csv"), join(PRICES_DIR, "willsgrove-selling-map2.csv")].filter((f) => existsSync(f));
  const code = (arg("list-code") ?? "WILLSGROVE-USD").trim().toUpperCase();
  const listName = arg("list-name") ?? "Willsgrove selling price book";
  const from = arg("from") ?? businessToday();
  const out = arg("out") ?? PRICES_DIR;
  if (!isRealDate(from)) throw new Error("--from must be a date like 2026-12-16.");
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) throw new Error("--list-code may use letters, digits, - and _ only.");
  mkdirSync(out, { recursive: true });

  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator found to record as the author.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is changed; add --confirm to save)"} - list ${code} - prices from ${from} - recorded as ${actor.email}`);

  // ---- 1. Read and match the price book (no writes) ----
  const sheet = await readPriceSheet(readFileSync(file), basename(file));
  if (!sheet.ok) throw new Error(`${file}: ${sheet.message}`);
  const plan = await planSheet(sheet.rows, { kind: "SELLING", priceListId: "reset-plan" });

  const mapCodes = new Map<string, string>();
  for (const f of mapFiles) for (const [k, v] of parseMapRecords(parseCsvRecords(stripBom(readFileSync(f, "utf8"))))) mapCodes.set(k, v);
  const mapProducts = await prisma.product.findMany({ where: { sapItemCode: { in: [...new Set(mapCodes.values())] }, status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true } });
  const idByCode = new Map(mapProducts.map((p) => [p.sapItemCode, p.id]));
  const mappedByKey = new Map<string, string>();
  const missingMapCodes: string[] = [];
  for (const [key, c] of mapCodes) {
    const id = idByCode.get(c);
    if (id) mappedByKey.set(key, id);
    else missingMapCodes.push(`${key} -> ${c}`);
  }

  const selection = selectResetRows(plan.rows.map((r) => ({ rowNumber: r.rowNumber, name: r.name, price: r.price, status: r.status, productId: r.productId })), mappedByKey);
  const badPrices: string[] = [];
  const load: (ResetLoadRow & { value: string })[] = [];
  for (const r of selection.load) {
    const v = validateUnitPrice(r.price);
    if (v.ok) load.push({ ...r, value: v.value });
    else badPrices.push(`row ${r.rowNumber} ${r.name}: ${v.message}`);
  }
  const products = await prisma.product.findMany({ where: { id: { in: load.map((r) => r.productId) } }, select: { id: true, sapItemCode: true, itemName: true } });
  const productById = new Map(products.map((p) => [p.id, p]));

  // ---- 2. What exists today ----
  const [lists, overrideCount, customerCount, nonUsdCustomers] = await Promise.all([
    prisma.priceList.findMany({ where: { isDemo: false }, orderBy: { code: "asc" }, select: { id: true, code: true, status: true, currencyCode: true, _count: { select: { entries: true, customers: true } } } }),
    prisma.customerProductPrice.count({ where: { customer: { isDemo: false } } }),
    prisma.customer.count({ where: { isDemo: false } }),
    prisma.customer.findMany({ where: { isDemo: false, currencyCode: { not: null, notIn: ["USD"] } }, select: { name: true, currencyCode: true }, take: 50 }),
  ]);
  const existing = lists.find((l) => l.code === code);
  if (existing && existing.currencyCode !== "USD") throw new Error(`Price list ${code} exists but is in ${existing.currencyCode}, not USD. Choose another --list-code.`);

  console.log(`\nPRICE BOOK  ${basename(file)}`);
  console.log(`  rows read ${sheet.rows.length} | placeholder/blank prices left out ${sheet.problems.length}`);
  console.log(`  will load ${load.length}  (certain ${load.filter((r) => r.via === "MATCHED").length}, from map files ${load.filter((r) => r.via === "MAP").length})`);
  console.log(`  not loaded: ${selection.unmatched.length} without a product, ${selection.duplicates.length} pointing at a product already loaded, ${badPrices.length} invalid price`);
  if (missingMapCodes.length) console.log(`  map entries whose product code is not an active product (ignored): ${missingMapCodes.length}\n    ${missingMapCodes.join("\n    ")}`);
  selection.duplicates.forEach((d) => console.log(`  duplicate: row ${d.rowNumber} "${d.name}" ${d.price} -> same product as "${d.keptName}" (kept the first)`));
  badPrices.forEach((b) => console.log(`  invalid: ${b}`));

  console.log(`\nREMOVED BY THE RESET`);
  lists.forEach((l) => console.log(`  ${l.code} (${l.status}, ${l.currencyCode}): ${l._count.entries} selling prices deleted, ${l._count.customers} customers move to ${code}${l.code === code ? "" : " - list set INACTIVE"}`));
  console.log(`  customer-specific prices deleted: ${overrideCount}`);
  console.log(`\nAFTER THE RESET`);
  console.log(`  ${code} "${listName}" (${existing ? "existing list" : "new list"}, USD): ${load.length} prices from ${from}`);
  console.log(`  all ${customerCount} customers use ${code}`);
  if (nonUsdCustomers.length) console.log(`  note: ${nonUsdCustomers.length} customer(s) have a non-USD currency on record; they will be priced from this USD list:\n    ${nonUsdCustomers.map((c) => `${c.name} (${c.currencyCode})`).join("\n    ")}`);

  // Review file for the rows a person must still match on the Prices screen.
  const reviewFile = join(out, "selling-reset-needs-review.csv");
  const reviewRows = [
    ...selection.unmatched.map((r) => { const p = plan.rows.find((x) => x.rowNumber === r.rowNumber); return csv([r.rowNumber, r.name, r.price, "NO PRODUCT", ...[0, 1, 2].flatMap((i) => [p?.candidates[i]?.name, p?.candidates[i]?.code])]); }),
    ...selection.duplicates.map((d) => csv([d.rowNumber, d.name, d.price, `SAME PRODUCT AS "${d.keptName}"`, "", "", "", "", "", ""])),
  ];
  writeFileSync(reviewFile, ["ROW,SHEET_NAME,SHEET_PRICE,WHY,SUGGESTION_1,SUGGESTION_1_CODE,SUGGESTION_2,SUGGESTION_2_CODE,SUGGESTION_3,SUGGESTION_3_CODE", ...reviewRows].join("\r\n") + "\r\n");
  console.log(`\nRows still to add by hand: ${reviewFile}`);

  if (!confirm) { console.log("\nDry run finished. Nothing was changed. Run again with --confirm to reset."); return; }
  if (load.length === 0) throw new Error("Nothing to load - refusing to delete the current prices.");

  // ---- 3. The reset, all or nothing ----
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = join(out, `backup-selling-prices-${stamp}.csv`);
  const validFrom = dayStart(from);

  const result = await prisma.$transaction(async (tx) => {
    // Backup first, from inside the transaction, so it is exactly what is deleted.
    const oldEntries = await tx.priceListEntry.findMany({ where: { priceList: { isDemo: false } }, orderBy: [{ priceListId: "asc" }, { sapItemCodeSnapshot: "asc" }], select: { id: true, sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true, priceList: { select: { code: true } } } });
    const oldOverrides = await tx.customerProductPrice.findMany({ where: { customer: { isDemo: false } }, select: { id: true, unitPrice: true, currencyCode: true, customer: { select: { name: true, sapCustomerCode: true } }, product: { select: { sapItemCode: true } } } });
    writeFileSync(backupFile, [
      "KIND,PRICE_LIST_OR_CUSTOMER,SAP_ITEM_CODE,UNIT_PRICE,CURRENCY,VALID_FROM,VALID_TO,ID",
      ...oldEntries.map((e) => csv(["LIST", e.priceList.code, e.sapItemCodeSnapshot, e.unitPrice.toString(), "", e.validFrom.toISOString().slice(0, 10), e.validTo?.toISOString().slice(0, 10), e.id])),
      ...oldOverrides.map((o) => csv(["CUSTOMER", `${o.customer.name}${o.customer.sapCustomerCode ? ` (${o.customer.sapCustomerCode})` : ""}`, o.product.sapItemCode, o.unitPrice.toString(), o.currencyCode, "", "", o.id])),
    ].join("\r\n") + "\r\n");

    const list = existing
      ? await tx.priceList.update({ where: { id: existing.id }, data: { status: "ACTIVE", name: listName }, select: { id: true } })
      : await tx.priceList.create({ data: { code, name: listName, currencyCode: "USD", isDemo: false }, select: { id: true } });

    const deletedEntries = await tx.priceListEntry.deleteMany({ where: { priceList: { isDemo: false } } });
    const deletedOverrides = await tx.customerProductPrice.deleteMany({ where: { customer: { isDemo: false } } });
    const created = await tx.priceListEntry.createMany({
      data: load.map((r) => ({ priceListId: list.id, productId: r.productId, sapItemCodeSnapshot: productById.get(r.productId)!.sapItemCode, unitPrice: r.value, validFrom, isDemo: false })),
    });
    // "Same price as" links on this list: followers take their leader's new price.
    await syncLinkedPrices(tx, list.id);
    const moved = await tx.customer.updateMany({ where: { isDemo: false }, data: { priceListId: list.id } });
    const deactivated = await tx.priceList.updateMany({ where: { isDemo: false, id: { not: list.id }, status: "ACTIVE" }, data: { status: "INACTIVE" } });

    await tx.auditEvent.create({
      data: {
        actorId: actor.id,
        action: "SELLING_PRICES_RESET",
        entityType: "PriceList",
        entityId: list.id,
        beforeData: { priceLists: lists.map((l) => ({ code: l.code, status: l.status, entries: l._count.entries, customers: l._count.customers })), customerPrices: oldOverrides.length, backupFile: basename(backupFile) },
        afterData: { listCode: code, listName, effectiveFrom: from, source: basename(file), loaded: created.count, deletedListPrices: deletedEntries.count, deletedCustomerPrices: deletedOverrides.count, customersAssigned: moved.count, listsDeactivated: deactivated.count, notLoaded: selection.unmatched.length + selection.duplicates.length + badPrices.length },
      },
    });
    return { created: created.count, deletedEntries: deletedEntries.count, deletedOverrides: deletedOverrides.count, moved: moved.count, deactivated: deactivated.count };
  }, { maxWait: 15_000, timeout: 120_000 });

  console.log(`\nDONE`);
  console.log(`  old selling prices deleted ${result.deletedEntries}, customer-specific prices deleted ${result.deletedOverrides}`);
  console.log(`  ${result.created} prices added to ${code}; ${result.moved} customers now use it; ${result.deactivated} other list(s) set INACTIVE`);
  console.log(`  backup of the old prices: ${backupFile}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
