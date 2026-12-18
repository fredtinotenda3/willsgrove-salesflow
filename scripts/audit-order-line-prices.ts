/**
 * Milestone 33 -- checks the selling price and buying cost on existing order lines against the two price books, and
 * (only when asked) corrects the lines where the book value is certain for that line.
 *
 *   Unit Price <- Selling Prices book ONLY      Unit Cost <- Buying Costs book ONLY      never one for the other
 *
 * REPORT (read-only, the default):
 *   npm run db:audit-line-prices -- --trip TRP-20261215-61DC2789 --selling "<selling book.xlsx>" --buying "<buying book.xlsx>"
 *   npm run db:audit-line-prices -- --order ORD-20261215-491A63ED --order ORD-... --selling ... --buying ...
 * SHOW WHAT WOULD BE WRITTEN:   add --apply
 * WRITE (one transaction):      add --apply --confirm      [--actor you@example.com]
 * Options: --out <folder>  where the CSV and summary go (default business-data/prices/line-audit-<date>)
 *          --prices-only / --costs-only  correct only one of the two
 *          --relink ORD-20261215-491A63ED:7=0007   (repeatable) a person's choice of the product that IS the PO item
 *                   for that order line, when the line points at a different item and the book has several candidates
 *
 * Rules (lib/pricing/line-audit-core.ts): a value is written only when the book row is the SAME item and size as the
 * PO wording on the line, in a unit that fits; near matches, other sizes, unit problems and disagreeing rows are
 * listed for a person. A price is never changed on a line the customer was invoiced for in SAP at the line's price.
 * Corrections:
 *   price -> approvedUnitPrice (the customer's own price on the line is kept as it was submitted)
 *   cost  -> unitCost with unitCostSource PRICE_BOOK (the trip result uses it ahead of the catalogue cost): EXACTLY
 *            the Avg_Cost on the product's row, in the product's end unit (lib/products/end-unit.ts)
 *   re-link -> productId / sapItemCodeSnapshot to the product that IS the PO item, and requestedUnitCode to its unit
 *            when the line was in another kind of unit (the quantity is the PO's and is kept)
 * Every change is an AuditEvent with the value before, the value after, the book file, its SHA-256 and row.
 * Safe to run again: a corrected line reports OK.
 * Scope is required: --trip / --order, or --all for every order that is not CANCELLED or REJECTED. --all corrects
 * buying costs only (--costs-only is required with it): a customer's selling price is that customer's, and the Selling
 * Prices book is not every customer's price list. With --all, each order is saved in its own transaction, so one order
 * that changed while checking does not hold back the others; it is reported and left as it was.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Prisma } from "@prisma/client";
import { readPriceBook, type PriceBookFile } from "@/lib/pricing/sheet-file";
import { indexCatalogue, reconcileBook } from "@/lib/pricing/price-book-core";
import { auditCsv, auditLine, buildBookIndex, summariseAudit, willWrite, type AuditLineInput, type LineAudit } from "@/lib/pricing/line-audit-core";
import { businessDate, pickUnitCost, VERIFIED_LINE_COST_SOURCE } from "@/lib/contribution/line-unit-cost";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";

const many = (name: string) => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1].trim()] : []));
const one = (name: string) => many(name)[0];
const flag = (name: string) => process.argv.includes(`--${name}`);
const USD = "USD";

async function readBook(file: string | undefined, expect: "SELLING_BOOK" | "BUYING_BOOK"): Promise<Extract<PriceBookFile, { ok: true }>> {
  const which = expect === "SELLING_BOOK" ? "selling" : "buying";
  if (!file) throw new Error(`Give the ${which === "selling" ? "Selling Prices" : "Buying Costs"} book: --${which} "<file.xlsx>"`);
  const book = await readPriceBook(readFileSync(file), basename(file));
  if (!book.ok) throw new Error(`${file}: ${book.message}`);
  if (book.layout.signature !== expect) throw new Error(`${file} is not the ${which === "selling" ? "Selling Prices book (Order Code, Name, Supplier, Nett Cost)" : "Buying Costs book (ItemCode, Description, Avg_Cost)"}. Check you passed the right file to --${which}.`);
  return book;
}

async function main() {
  const trips = many("trip").map((v) => v.toUpperCase());
  const orders = many("order").map((v) => v.toUpperCase());
  const all = flag("all");
  if (all && (trips.length || orders.length)) throw new Error("Use --all on its own, or name --trip / --order; not both.");
  if (!all && trips.length === 0 && orders.length === 0) throw new Error("Say which orders to check: --trip TRP-... and/or --order ORD-... (repeatable), or --all --costs-only for every order.");
  if (all && !flag("costs-only")) throw new Error("--all corrects buying costs only: add --costs-only. Selling prices differ per customer, so they are checked per trip or order.");
  const apply = flag("apply");
  const confirm = flag("confirm");
  const doPrices = !flag("costs-only");
  const doCosts = !flag("prices-only");
  // Decisions: ORDER:LINE=SAPCODE
  const decisions = new Map<string, string>();
  for (const d of many("relink")) {
    const m = /^(ORD-[A-Z0-9-]+):(\d+)=([A-Za-z0-9-]+)$/i.exec(d);
    if (!m) throw new Error(`--relink "${d}": write it as ORD-20261215-491A63ED:7=0007 (order, line number, SAP code).`);
    decisions.set(`${m[1].toUpperCase()}:${Number(m[2])}`, m[3]);
  }
  const selling = await readBook(one("selling"), "SELLING_BOOK");
  const buying = await readBook(one("buying"), "BUYING_BOOK");

  const { prisma } = await import("@/lib/prisma");
  try {
    // ---- scope: the orders on the trips, plus any orders named
    const tripRows = trips.length
      ? await prisma.trip.findMany({ where: { reference: { in: trips } }, select: { id: true, reference: true, departedAt: true, createdAt: true, dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { orderId: true } } } })
      : [];
    const missingTrips = trips.filter((t) => !tripRows.some((r) => r.reference === t));
    if (missingTrips.length) throw new Error(`Trip(s) not found: ${missingTrips.join(", ")}`);
    const dateByOrder = new Map<string, string>();
    for (const t of tripRows) for (const d of t.dispatchRecords) dateByOrder.set(d.orderId, businessDate(t.departedAt ?? t.createdAt));
    const orderRows = await prisma.customerOrder.findMany({
      where: all
        ? { status: { notIn: ["CANCELLED", "REJECTED"] } }
        : { OR: [{ id: { in: [...dateByOrder.keys()] } }, ...(orders.length ? [{ reference: { in: orders } }] : [])] },
      orderBy: { reference: "asc" },
      select: {
        id: true,
        reference: true,
        currency: true,
        status: true,
        orderDate: true,
        customer: { select: { name: true } },
        lines: {
          orderBy: { lineNumber: "asc" },
          select: {
            id: true,
            lineNumber: true,
            originalProductDescription: true,
            requestedUnitCode: true,
            requestedQuantity: true,
            customerUnitPrice: true,
            approvedUnitPrice: true,
            unitCost: true,
            unitCostSource: true,
            createdAt: true,
            product: { select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } },
            matchedSapInvoiceLines: { where: { sapInvoice: { isCancelledOrReversed: false } }, select: { unitPrice: true } },
          },
        },
      },
    });
    const missingOrders = orders.filter((o) => !orderRows.some((r) => r.reference === o));
    if (missingOrders.length) throw new Error(`Order(s) not found: ${missingOrders.join(", ")}`);
    const skipped = orderRows.filter((o) => o.currency !== USD);
    const scoped = orderRows.filter((o) => o.currency === USD);

    // ---- the catalogue, for matching Selling Prices rows to products (same matcher and confirmed names as M31)
    const [products, aliasRows] = await Promise.all([
      prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
      prisma.priceSheetAlias.findMany({ select: { aliasKey: true, productId: true, confirmedAt: true } }),
    ]);
    const index = indexCatalogue(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure?.trim().toUpperCase() || null })));
    const aliases = new Map(aliasRows.filter((a) => a.confirmedAt).map((a) => [a.aliasKey, a.productId]));
    const legacyAliases = new Map(aliasRows.filter((a) => !a.confirmedAt).map((a) => [a.aliasKey, a.productId]));
    const sellRows = reconcileBook(selling.rows, index, { codeIsSap: selling.layout.codeIsSap, allowEquivalents: true, aliases, legacyAliases });
    const books = buildBookIndex(sellRows, buying.rows, products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure?.trim().toUpperCase() || null })));

    // ---- the cost each line is valued at today by the trip result (same rule as lib/contribution/queries.ts)
    const productIds = [...new Set(scoped.flatMap((o) => o.lines.map((l) => l.product?.id)).filter((v): v is string => !!v))];
    const costRows = productIds.length ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: USD }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
    const costsByProduct = new Map<string, typeof costRows>();
    for (const c of costRows) costsByProduct.set(c.productId, [...(costsByProduct.get(c.productId) ?? []), c]);
    const today = businessDate(new Date());

    const inputs: AuditLineInput[] = scoped.flatMap((o) =>
      o.lines.map((l) => {
        const day = dateByOrder.get(o.id) ?? today;
        const row = l.product ? resolveEffectiveCost(costsByProduct.get(l.product.id) ?? [], USD, day) : null;
        const used = pickUnitCost({ row, lineUnit: l.requestedUnitCode, frozen: l.unitCost ? { unitCost: l.unitCost, enteredOn: businessDate(l.createdAt), source: l.unitCostSource } : null });
        return {
          orderLineId: l.id,
          orderId: o.id,
          orderReference: o.reference,
          customerName: o.customer.name,
          lineNumber: l.lineNumber,
          poDescription: l.originalProductDescription,
          lineUnit: l.requestedUnitCode,
          quantity: l.requestedQuantity.toFixed(4),
          product: l.product ? { id: l.product.id, code: l.product.sapItemCode, name: l.product.itemName, unit: l.product.unitOfMeasure?.trim().toUpperCase() || null } : null,
          currentPrice: (l.approvedUnitPrice ?? l.customerUnitPrice)?.toFixed(4) ?? null,
          currentCost: l.unitCost?.toFixed(4) ?? null,
          currentCostSource: l.unitCostSource,
          costInUse: used.status === "COSTED" ? used.unitCost : null,
          costInUseFrom: used.status === "COSTED" ? (used.source ?? "PRODUCT_COST") : null,
          invoicedPrices: l.matchedSapInvoiceLines.map((m) => m.unitPrice?.toFixed(4)).filter((v): v is string => !!v),
        } satisfies AuditLineInput;
      })
    );
    const usedDecisions = new Set<string>();
    const audits: LineAudit[] = inputs.map((i) => {
      const key = `${i.orderReference}:${i.lineNumber}`;
      const decided = decisions.get(key) ?? null;
      if (decided) usedDecisions.add(key);
      return auditLine(i, books, decided);
    });
    const unused = [...decisions.keys()].filter((k) => !usedDecisions.has(k));
    if (unused.length) throw new Error(`--relink names line(s) not in scope: ${unused.join(", ")}. Nothing was checked or saved.`);
    // A field excluded by --prices-only/--costs-only is reported but never written.
    const writesPrice = (a: LineAudit) => doPrices && willWrite(a.price);
    const writesCost = (a: LineAudit) => doCosts && willWrite(a.cost);
    const writesRelink = (a: LineAudit) => doCosts && a.relink !== null && willWrite(a.cost);
    const s = summariseAudit(audits);

    // ---- report
    const out = one("out") ?? join("business-data", "prices", `line-audit-${today}`);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "lines.csv"), auditCsv(audits));
    const v = (r: Record<string, number>) => Object.entries(r).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
    const perOrder = scoped.map((o) => {
      const mine = audits.filter((a) => a.line.orderId === o.id);
      return `  ${o.reference.padEnd(24)} ${o.customer.name.slice(0, 32).padEnd(32)} lines ${String(mine.length).padStart(3)} | price to fix ${mine.filter(writesPrice).length} | cost to fix ${mine.filter(writesCost).length} | for a person ${mine.filter((a) => a.price.verdict === "NEEDS_PERSON" || a.cost.verdict === "NEEDS_PERSON").length}`;
    });
    const summary = [
      "ORDER LINE PRICE AUDIT (Milestone 33)",
      `Generated ${new Date().toISOString()} -- ${apply ? (confirm ? "APPLY (the corrections below are written in one transaction)" : "APPLY DRY RUN (nothing written)") : "REPORT ONLY (nothing written)"}`,
      `Selling Prices book: ${selling.fileName} [sheet ${selling.sheetName}, sha256 ${selling.sha256.slice(0, 16)}...]`,
      `Buying Costs book:   ${buying.fileName} [sheet ${buying.sheetName}, sha256 ${buying.sha256.slice(0, 16)}...]`,
      `Scope: ${all ? "ALL orders (not cancelled or rejected)" : [...trips, ...orders].join(", ")} -> ${scoped.length} USD order(s)${skipped.length ? `, ${skipped.length} non-USD order(s) skipped (${skipped.map((o) => o.reference).join(", ")})` : ""}`,
      "",
      `Lines checked ............................. ${s.lines}`,
      `Selling price: ${v(s.price)}`,
      `Buying cost:   ${v(s.cost)}`,
      `Lines that would be corrected ............. ${audits.filter((a) => writesPrice(a) || writesCost(a)).length}  (prices ${audits.filter(writesPrice).length}, costs ${audits.filter(writesCost).length}, of which re-linked to the PO item ${audits.filter(writesRelink).length})`,
      `Lines where a person must choose the product (see CHOICES; decide with --relink ORDER:LINE=CODE) .. ${audits.filter((a) => a.choices).length}`,
      `Lines with warnings (see FLAGS column) .... ${s.flagged}`,
      "",
      ...perOrder,
      "",
      "OK = already the book value; WRONG/MISSING = certain book value, corrected on --apply --confirm;",
      "INVOICED = differs from the book but invoiced in SAP at the line price (fix SAP first); NEEDS_PERSON = close but not",
      "certain (see the reason); NO_BOOK = not in that book. Nothing uncertain is written.",
    ].join("\n");
    writeFileSync(join(out, "summary.txt"), summary + "\n");
    console.log(summary);
    console.log(`\nReport: ${join(out, "lines.csv")}`);

    if (!apply) return;
    const actor = await prisma.user.findFirst({
      where: one("actor") ? { email: { equals: one("actor")!, mode: "insensitive" }, status: "ACTIVE" } : { role: "ADMINISTRATOR", status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
      select: { id: true, email: true, role: true },
    });
    if (!actor) throw new Error(one("actor") ? `No active user with email ${one("actor")}.` : "No active administrator to record the corrections under. Pass --actor <email>.");
    if (actor.role !== "ADMINISTRATOR" && actor.role !== "SALES_MANAGER") throw new Error("Corrections must be recorded under a sales manager or an administrator.");
    const toWrite = audits.filter((a) => writesPrice(a) || writesCost(a));
    for (const a of toWrite) {
      if (writesPrice(a)) console.log(`  ${confirm ? "SET" : "would set"} price ${a.line.orderReference} line ${a.line.lineNumber} "${a.line.poDescription.trim()}": ${a.price.current ?? "none"} -> ${a.price.book}  (Selling Prices row ${a.price.bookRow})`);
      if (writesRelink(a)) console.log(`  ${confirm ? "SET" : "would set"} product ${a.line.orderReference} line ${a.line.lineNumber} "${a.line.poDescription.trim()}": ${a.line.product ? `${a.line.product.code} ${a.line.product.name} [${a.line.lineUnit}]` : "none"} -> ${a.relink!.product.code} ${a.relink!.product.name} [${a.relink!.unit}] (${a.relink!.how === "DECIDED" ? "your decision" : "only match"})`);
      if (writesCost(a)) console.log(`  ${confirm ? "SET" : "would set"} cost  ${a.line.orderReference} line ${a.line.lineNumber} "${a.line.poDescription.trim()}": ${a.cost.current ?? "none"} -> ${a.cost.book}  (Buying Costs row ${a.cost.bookRow})`);
    }
    if (!confirm) {
      console.log(`\nDRY RUN: ${toWrite.length} line(s) would be corrected. Add --confirm to write.`);
      return;
    }
    if (toWrite.length === 0) {
      console.log("\nNothing to correct.");
      return;
    }
    const saveBatch = (batch: LineAudit[]) => prisma.$transaction(
      async (tx) => {
        for (const a of batch) {
          // Re-read under a row lock: write only if the line is still as it was when checked.
          const now = await tx.$queryRaw<{ approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null; unitCost: Prisma.Decimal | null; unitCostSource: string | null; productId: string | null; requestedUnitCode: string }[]>`SELECT "approvedUnitPrice", "customerUnitPrice", "unitCost", "unitCostSource", "productId", "requestedUnitCode" FROM "OrderLine" WHERE "id" = ${a.line.orderLineId} FOR UPDATE`;
          const row = now[0];
          if (!row) throw new Error(`Order line ${a.line.orderLineId} disappeared; nothing was saved.`);
          const priceNow = (row.approvedUnitPrice ?? row.customerUnitPrice)?.toFixed(4) ?? null;
          if (priceNow !== a.line.currentPrice || (row.unitCost?.toFixed(4) ?? null) !== a.line.currentCost || row.productId !== (a.line.product?.id ?? null) || row.requestedUnitCode !== a.line.lineUnit) throw new Error(`${a.line.orderReference} line ${a.line.lineNumber} changed while checking; nothing was saved. Run again.`);
          const data: Prisma.OrderLineUpdateInput = {};
          const before: Record<string, string | null> = {};
          const after: Record<string, string | null> = {};
          if (writesPrice(a)) {
            data.approvedUnitPrice = new Prisma.Decimal(a.price.book!);
            before.price = priceNow;
            before.approvedUnitPrice = row.approvedUnitPrice?.toFixed(4) ?? null;
            after.approvedUnitPrice = a.price.book;
          }
          if (writesRelink(a)) {
            const r = a.relink!;
            data.product = { connect: { id: r.product.id } };
            data.sapItemCodeSnapshot = r.product.code;
            data.requestedUnitCode = r.unit;
            before.productId = row.productId;
            before.productCode = a.line.product?.code ?? null;
            before.productName = a.line.product?.name ?? null;
            before.requestedUnitCode = row.requestedUnitCode;
            after.productId = r.product.id;
            after.productCode = r.product.code;
            after.productName = r.product.name;
            after.requestedUnitCode = r.unit;
            after.relink = `${r.how}: ${r.why}`;
          }
          if (writesCost(a)) {
            data.unitCost = new Prisma.Decimal(a.cost.book!);
            data.unitCostSource = VERIFIED_LINE_COST_SOURCE;
            before.unitCost = row.unitCost?.toFixed(4) ?? null;
            before.unitCostSource = row.unitCostSource;
            before.costInUse = a.line.costInUse;
            after.unitCost = a.cost.book;
            after.unitCostSource = VERIFIED_LINE_COST_SOURCE;
          }
          await tx.orderLine.update({ where: { id: a.line.orderLineId }, data });
          await tx.auditEvent.create({
            data: {
              actorId: actor.id,
              action: "ORDER_LINE_CORRECTED_FROM_PRICE_BOOK",
              entityType: "OrderLine",
              entityId: a.line.orderLineId,
              beforeData: before,
              afterData: {
                ...after,
                orderId: a.line.orderId,
                orderReference: a.line.orderReference,
                lineNumber: a.line.lineNumber,
                poDescription: a.line.poDescription,
                lineUnit: a.line.lineUnit,
                price: writesPrice(a) ? { book: "SELLING", file: selling.fileName, sha256: selling.sha256, row: a.price.bookRow, bookName: a.price.bookName, method: a.price.method } : null,
                cost: writesCost(a) ? { book: "BUYING", file: buying.fileName, sha256: buying.sha256, row: a.cost.bookRow, bookName: a.cost.bookName, method: a.cost.method } : null,
                source: "scripts/audit-order-line-prices.ts",
              } as Prisma.InputJsonValue,
            },
          });
        }
      },
      { timeout: 120_000, maxWait: 15_000 }
    );
    if (!all) {
      await saveBatch(toWrite);
    } else {
      const byOrder = new Map<string, LineAudit[]>();
      for (const a of toWrite) byOrder.set(a.line.orderReference, [...(byOrder.get(a.line.orderReference) ?? []), a]);
      let saved = 0;
      const failed: string[] = [];
      for (const [ref, batch] of byOrder) {
        try {
          await saveBatch(batch);
          saved += batch.length;
          console.log(`  saved ${ref}: ${batch.length} line(s)`);
        } catch (error) {
          failed.push(`${ref}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (failed.length) {
        console.log(`\nSAVED ${saved} line(s); ${failed.length} order(s) NOT saved (left exactly as they were):`);
        for (const f of failed) console.log(`  ${f}`);
        console.log("Run the same command again to pick them up.");
        process.exitCode = 1;
        return;
      }
    }
    console.log(`\nSAVED: ${toWrite.length} line(s) corrected under ${actor.email}. Run the same command without --apply to see them reported as OK.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
