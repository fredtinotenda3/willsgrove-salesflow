import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { runAutoMatchForInvoice, recomputeInvoiceHeaderStatus } from "@/lib/invoice-reconciliation/match-invoice";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { recordProductAlias } from "@/lib/matching/aliases";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { setCustomerPrice } from "@/lib/pricing/customer-prices";
import { addSellingPrice, businessToday, changeSellingPrice } from "@/lib/pricing/price-admin";
import { pickShownEntry, pricesEqual } from "@/lib/pricing/price-core";
import { unlinkPrice } from "@/lib/pricing/price-links";
import { indexCatalogue, type CatalogueIndex } from "@/lib/pricing/price-book-core";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { normalizeMatchText } from "@/lib/matching/normalize";
import { matchLine } from "./line-match";
import { ALL, isStandardCustomer, planOrderFix, pricePaid, sameDescription, type Catalogue, type CataloguePrice, type CatalogueProduct, type InvoiceEvidence, type OrderFix } from "./core";

/**
 * Milestone 63 -- brings products, selling prices and existing orders into line with the SAP invoices. Each part has a
 * plan (reads only) and an apply. Prices go through the same functions as the Prices screen, so history and audit stay.
 */
const day = (d: Date) => d.toISOString().slice(0, 10);
const str = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());

/** Every line of every verified, uncancelled SAP invoice in the system. */
export async function loadInvoiceEvidence(): Promise<InvoiceEvidence[]> {
  const rows = await prisma.sapInvoice.findMany({
    where: { isDemo: false, isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" }, invoiceDate: { not: null } },
    select: { sapDocNum: true, invoiceDate: true, customerSapCode: true, customerName: true, currencyCode: true, lines: { select: { sapItemCode: true, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, unitPrice: true, discount: true, taxAmount: true, grossAmount: true } } },
  });
  return rows.flatMap((i) => i.lines.flatMap((l) => (l.sapItemCode && l.sapItemDescription ? [{
    invoice: i.sapDocNum, date: day(i.invoiceDate!), customerCode: i.customerSapCode ?? "", customerName: i.customerName ?? "", currency: i.currencyCode ?? "",
    code: l.sapItemCode, description: l.sapItemDescription, unit: l.unitOfMeasure, quantity: l.quantityInvoiced.toString(), unitPrice: str(l.unitPrice), discount: str(l.discount), vat: str(l.taxAmount), gross: str(l.grossAmount),
  }] : [])));
}

// ---------------------------------------------------------------------------------------------------------------
// Products

/** Barcode, item group and a unit SAP leaves blank are not on an invoice: they come from the product in the system. */
export async function fillFromSystem(products: readonly CatalogueProduct[]): Promise<CatalogueProduct[]> {
  const need = products.filter((p) => !p.group || !p.barcode || !p.unit).map((p) => p.code);
  const found = new Map((await prisma.product.findMany({ where: { sapItemCode: { in: need } }, select: { sapItemCode: true, barcode: true, category: true, unitOfMeasure: true } })).map((p) => [p.sapItemCode, p]));
  return products.map((p) => { const f = found.get(p.code); return { ...p, barcode: p.barcode || f?.barcode?.trim() || "", group: p.group || f?.category?.trim() || "", unit: p.unit || f?.unitOfMeasure?.trim().toUpperCase() || "" }; });
}

export type ProductChange = { product: CatalogueProduct; id: string | null; oldName: string | null; oldUnit: string | null; name: string | null; unit: string | null; barcode: string | null; group: string | null; activate: boolean; costUnit: string | null };

export async function planProducts(cat: Catalogue): Promise<ProductChange[]> {
  const found = await prisma.product.findMany({
    where: { sapItemCode: { in: cat.products.map((p) => p.code) } },
    select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true, barcode: true, category: true, status: true, costs: { where: { currency: "USD" }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], take: 1, select: { unitOfMeasure: true } } },
  });
  const byCode = new Map(found.map((p) => [p.sapItemCode, p]));
  return cat.products.flatMap((p): ProductChange[] => {
    const had = byCode.get(p.code);
    if (!had) return [{ product: p, id: null, oldName: null, oldUnit: null, name: p.description, unit: p.unit || null, barcode: p.barcode || null, group: p.group || null, activate: false, costUnit: null }];
    const unitNow = had.unitOfMeasure?.trim().toUpperCase() || null;
    const name = sameDescription(had.itemName, p.description) ? null : p.description;
    const unit = p.unit && p.unit !== unitNow ? p.unit : null;
    const activate = had.status !== "ACTIVE";
    // A blank cell changes nothing; Excel drops a barcode's leading zeros.
    const digits = (v: string | null) => (v ?? "").trim().replace(/^0+/, "");
    const barcode = p.barcode && digits(p.barcode) !== digits(had.barcode) ? p.barcode : null;
    const group = p.group && p.group !== (had.category ?? "").trim() ? p.group : null;
    if (!name && !unit && !barcode && !group && !activate) return [];
    const cost = had.costs[0]?.unitOfMeasure ?? null;
    return [{ product: p, id: had.id, oldName: had.itemName, oldUnit: unitNow, name, unit, barcode, group, activate, costUnit: unit && cost && !costUnitMatches(cost, unit) ? cost : null }];
  });
}

export async function applyProducts(changes: readonly ProductChange[], actorId: string): Promise<void> {
  for (const c of changes) {
    await prisma.$transaction(async (tx) => {
      const data = { ...(c.name ? { itemName: c.name } : {}), ...(c.unit ? { unitOfMeasure: c.unit } : {}), ...(c.barcode ? { barcode: c.barcode } : {}), ...(c.group ? { category: c.group } : {}), ...(c.activate ? { status: "ACTIVE" as const } : {}) };
      const row = c.id
        ? await tx.product.update({ where: { id: c.id }, data, select: { id: true } })
        : await tx.product.create({ data: { sapItemCode: c.product.code, itemName: c.product.description, barcode: c.barcode, category: c.group, unitOfMeasure: c.unit }, select: { id: true } });
      await tx.auditEvent.create({ data: { actorId, action: c.id ? "PRODUCT_CORRECTED_FROM_SAP_INVOICE" : "PRODUCT_ADDED_FROM_SAP_INVOICE", entityType: "Product", entityId: row.id, beforeData: c.id ? { itemName: c.oldName, unitOfMeasure: c.oldUnit } : Prisma.JsonNull, afterData: { sapItemCode: c.product.code, ...data, source: "data/sap-catalogue/products.csv" } } });
    }, TRANSACTION_OPTIONS);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Selling prices

export type PriceChange = { row: CataloguePrice; old: string | null; unlinkFrom: string | null; problem: string | null };
export type PricePlan = { listCode: string; listId: string; customers: number; changes: PriceChange[]; same: number; followersToo: { leader: string; product: string }[] };

export async function planPrices(cat: Catalogue, listCode: string): Promise<PricePlan> {
  const list = await prisma.priceList.findUnique({ where: { code: listCode }, select: { id: true, code: true, status: true, currencyCode: true, _count: { select: { customers: true } } } });
  if (!list || list.status !== "ACTIVE" || list.currencyCode !== "USD") throw new Error(`There is no active USD price list with code ${listCode}. Name the right one with --list CODE.`);
  const codes = [...new Set(cat.prices.map((p) => p.code))];
  const customerCodes = [...new Set(cat.prices.map((p) => p.priceFor).filter((c) => c !== ALL))];
  const [entries, links, customers] = await Promise.all([
    prisma.priceListEntry.findMany({ where: { priceListId: list.id, sapItemCodeSnapshot: { in: codes } }, select: { sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true } }),
    prisma.priceLink.findMany({ where: { priceListId: list.id }, select: { product: { select: { sapItemCode: true, itemName: true } }, leader: { select: { sapItemCode: true, itemName: true } } } }),
    prisma.customer.findMany({ where: { sapCustomerCode: { in: customerCodes }, isDemo: false }, select: { sapCustomerCode: true, productPrices: { select: { unitPrice: true, currencyCode: true, product: { select: { sapItemCode: true } } } } } }),
  ]);
  const now = new Date();
  const wanted = new Map(cat.prices.filter((p) => p.priceFor === ALL).map((p) => [p.code, p.price]));
  const priceNow = new Map<string, string>();
  const future = new Set<string>();
  for (const code of codes) {
    const mine = entries.filter((e) => e.sapItemCodeSnapshot === code);
    const shown = pickShownEntry(mine, now);
    if (shown?.state === "CURRENT") priceNow.set(code, shown.entry.unitPrice.toString());
    if (mine.some((e) => e.validFrom > now)) future.add(code);
  }
  const leaderOf = new Map(links.map((l) => [l.product.sapItemCode, l.leader]));
  let same = 0;
  const changes = cat.prices.flatMap((row): PriceChange[] => {
    if (row.priceFor !== ALL) {
      const c = customers.find((x) => x.sapCustomerCode === row.priceFor);
      if (!c) return [{ row, old: null, unlinkFrom: null, problem: `no customer with SAP code ${row.priceFor}` }];
      const had = c.productPrices.find((p) => p.product.sapItemCode === row.code);
      if (had && had.currencyCode === "USD" && pricesEqual(had.unitPrice.toString(), row.price)) { same++; return []; }
      return [{ row, old: had ? had.unitPrice.toString() : null, unlinkFrom: null, problem: null }];
    }
    const old = priceNow.get(row.code) ?? null;
    const leader = leaderOf.get(row.code) ?? null;
    // A product that follows another keeps following while SAP charges the same for both.
    const leaderPrice = leader ? (wanted.get(leader.sapItemCode) ?? old) : null;
    const unlink = leader !== null && !pricesEqual(leaderPrice, row.price);
    if (!unlink && (leader !== null ? true : pricesEqual(old, row.price))) { same++; return []; }
    return [{ row, old, unlinkFrom: unlink ? leader!.itemName : null, problem: future.has(row.code) ? "a price starting later is already entered: change it on the Prices page" : null }];
  });
  const changing = new Set(changes.filter((c) => c.row.priceFor === ALL && !c.problem).map((c) => c.row.code));
  const followersToo = links.filter((l) => changing.has(l.leader.sapItemCode) && !wanted.has(l.product.sapItemCode)).map((l) => ({ leader: l.leader.itemName, product: `${l.product.sapItemCode} ${l.product.itemName}` }));
  return { listCode: list.code, listId: list.id, customers: list._count.customers, changes, same, followersToo };
}

export async function applyPrices(plan: PricePlan, actorId: string, progress: (n: number, of: number) => void = () => {}): Promise<{ done: number; failed: string[] }> {
  const failed: string[] = [];
  let done = 0;
  const todo = plan.changes.filter((c) => !c.problem);
  const [products, customers] = await Promise.all([
    prisma.product.findMany({ where: { sapItemCode: { in: todo.map((c) => c.row.code) } }, select: { id: true, sapItemCode: true } }),
    prisma.customer.findMany({ where: { sapCustomerCode: { in: todo.map((c) => c.row.priceFor) }, isDemo: false }, select: { id: true, sapCustomerCode: true } }),
  ]);
  const productId = new Map(products.map((p) => [p.sapItemCode, p.id]));
  // First the links that no longer hold, so that changing a leader does not overwrite a price set below.
  for (const c of todo) if (c.unlinkFrom && productId.has(c.row.code)) await unlinkPrice({ priceListId: plan.listId, productId: productId.get(c.row.code)! }, actorId);
  const today = businessToday();
  for (const [n, c] of todo.entries()) {
    if (n > 0 && n % 10 === 0) progress(n, todo.length);
    const id = productId.get(c.row.code);
    const label = `${c.row.code} ${c.row.description} (${c.row.priceFor})`;
    if (!id) { failed.push(`${label}: product not found`); continue; }
    if (c.row.priceFor !== ALL) {
      const r = await setCustomerPrice({ customerId: customers.find((x) => x.sapCustomerCode === c.row.priceFor)!.id, productId: id, unitPrice: c.row.price, currencyCode: "USD", reason: `SAP invoice ${c.row.invoice}` }, actorId, "IMPORT");
      if (r.ok) done++; else failed.push(`${label}: ${r.message}`);
      continue;
    }
    const open = await prisma.priceListEntry.findFirst({ where: { priceListId: plan.listId, OR: [{ productId: id }, { sapItemCodeSnapshot: c.row.code }], AND: [{ OR: [{ validTo: null }, { validTo: { gte: new Date() } }] }] }, orderBy: { validFrom: "desc" }, select: { id: true, unitPrice: true, validFrom: true } });
    if (open && pricesEqual(open.unitPrice.toString(), c.row.price)) { done++; continue; }
    const r = open
      ? await changeSellingPrice(open.id, { unitPrice: c.row.price, ...(day(open.validFrom) < today ? { mode: "change" as const, from: today } : { mode: "fix" as const }) }, actorId)
      : await addSellingPrice({ priceListId: plan.listId, productId: id, unitPrice: c.row.price }, actorId);
    if (r.ok) done++; else failed.push(`${label}: ${r.message}`);
  }
  return { done, failed };
}

// ---------------------------------------------------------------------------------------------------------------
// Orders

export type OrderPlan = { id: string; reference: string; customerId: string; customerName: string; comparable: boolean; invoiceIds: string[] } & OrderFix;

const ORDER_SELECT = {
  id: true, reference: true, status: true, comparedAt: true, customerId: true,
  customer: { select: { name: true, sapCustomerCode: true } },
  dispatchRecords: { where: { status: { not: "CANCELLED" as const } }, select: { id: true } },
  lines: { orderBy: { lineNumber: "asc" as const }, select: { id: true, lineNumber: true, originalProductDescription: true, sapItemCodeSnapshot: true, requestedQuantity: true, requestedUnitCode: true, customerUnitPrice: true, approvedUnitPrice: true, priceCheck: true, product: { select: { sapItemCode: true } } } },
} satisfies Prisma.CustomerOrderSelect;

/** Everything the plan needs from the product and price lists, read once for all orders. */
export type OrderContext = {
  index: CatalogueIndex;
  /** customer id -> product code -> price in force */
  prices: Map<string, Map<string, { price: string; own: boolean }>>;
  /** customer id -> normalised PO wording -> product code */
  aliases: Map<string, Map<string, string>>;
};

export async function loadOrderContext(cat: Catalogue): Promise<OrderContext> {
  const [products, customers, entries] = await Promise.all([
    prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
    prisma.customerOrder.findMany({ where: { isDemo: false, status: { notIn: ["CANCELLED", "REJECTED"] } }, distinct: ["customerId"], select: { customerId: true } }),
    prisma.priceListEntry.findMany({ where: { productId: { not: null }, priceList: { status: "ACTIVE", isDemo: false } }, distinct: ["productId"], select: { productId: true } }),
  ]);
  const ids = customers.map((c) => c.customerId);
  const [own, aliases] = await Promise.all([
    prisma.customerProductPrice.findMany({ where: { customerId: { in: ids } }, select: { productId: true } }),
    prisma.productAlias.findMany({ where: { customerId: { in: ids } }, select: { customerId: true, normalizedText: true, product: { select: { sapItemCode: true } } } }),
  ]);
  // Units and descriptions as they will be once the products file is applied, so the preview is exact.
  const fromSap = new Map(cat.products.map((p) => [p.code, p]));
  const codeOf = new Map(products.map((p) => [p.id, p.sapItemCode]));
  const priced = [...new Set([...entries.map((e) => e.productId!), ...own.map((o) => o.productId)])].filter((id) => codeOf.has(id));
  const prices: OrderContext["prices"] = new Map();
  for (let i = 0; i < ids.length; i += 5) {
    await Promise.all(ids.slice(i, i + 5).map(async (id) => {
      const r = await resolveCustomerPriceListPrices(prisma, id, priced);
      prices.set(id, new Map(r.currencyCode === "USD" ? [...r.priceByProductId].map(([pid, price]) => [codeOf.get(pid)!, { price, own: r.sourceByProductId.get(pid) === "CUSTOMER_OVERRIDE" }]) : []));
    }));
  }
  const words: OrderContext["aliases"] = new Map();
  for (const a of aliases) words.set(a.customerId!, (words.get(a.customerId!) ?? new Map<string, string>()).set(a.normalizedText, a.product.sapItemCode));
  return {
    index: indexCatalogue(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: fromSap.get(p.sapItemCode)?.description ?? p.itemName, unit: fromSap.get(p.sapItemCode)?.unit || p.unitOfMeasure?.trim().toUpperCase() || null }))),
    prices,
    aliases: words,
  };
}

async function planFor(db: PrismaTransactionClient | typeof prisma, where: Prisma.CustomerOrderWhereInput, cat: Catalogue, ctx: OrderContext): Promise<OrderPlan[]> {
  const orders = await db.customerOrder.findMany({ where: { ...where, isDemo: false, currency: "USD", status: { notIn: ["CANCELLED", "REJECTED", "DRAFT", "AWAITING_ACCEPTANCE"] } }, orderBy: { createdAt: "asc" }, select: ORDER_SELECT });
  const ids = orders.map((o) => o.id);
  const invoices = ids.length === 0 ? [] : await db.sapInvoice.findMany({
    where: { isCancelledOrReversed: false, source: { not: "SALESFLOW_RECORD" }, OR: [{ assignedOrderId: { in: ids } }, { lines: { some: { matchedOrderId: { in: ids } } } }] },
    select: { id: true, sapDocNum: true, assignedOrderId: true, lines: { select: { id: true, sapItemCode: true, sapItemDescription: true, quantityInvoiced: true, unitOfMeasure: true, unitPrice: true, discount: true, taxAmount: true, grossAmount: true, matchStatus: true, matchedOrderId: true, matchedOrderLineId: true } } },
  });
  const catalogue = { products: new Map(cat.products.map((p) => [p.code, p])), prices: new Map(cat.prices.map((p) => [`${p.priceFor}|${p.code}`, p])) };
  const invoicedCodes = new Map<string, Set<string>>();
  for (const p of cat.prices) invoicedCodes.set(p.priceFor, (invoicedCodes.get(p.priceFor) ?? new Set()).add(p.code));
  const none: ReadonlySet<string> = new Set();
  return orders.map((o) => {
    const invoiced = invoicedCodes.get(isStandardCustomer(o.customer.name) ? ALL : (o.customer.sapCustomerCode ?? "")) ?? none;
    const mineByCode = ctx.prices.get(o.customerId);
    const priceOf = (code: string) => catalogue.prices.get(`${o.customer.sapCustomerCode}|${code}`)?.price ?? (isStandardCustomer(o.customer.name) ? catalogue.prices.get(`${ALL}|${code}`)?.price : undefined) ?? mineByCode?.get(code)?.price ?? null;
    const mine = invoices.filter((i) => i.assignedOrderId === o.id || i.lines.some((l) => l.matchedOrderId === o.id));
    const plan = planOrderFix({
      locked: o.comparedAt !== null || o.dispatchRecords.length > 0,
      dispatched: o.dispatchRecords.length > 0,
      customerCode: o.customer.sapCustomerCode,
      customerName: o.customer.name,
      lines: o.lines.map((l) => {
        // A code left on the line without its product counts only when it is a real one.
        const code = l.product?.sapItemCode ?? (l.sapItemCodeSnapshot && ctx.index.byCode.has(l.sapItemCodeSnapshot) ? l.sapItemCodeSnapshot : null);
        const price = str(l.approvedUnitPrice ?? l.customerUnitPrice);
        const alias = ctx.aliases.get(o.customerId)?.get(normalizeMatchText(l.originalProductDescription)) ?? null;
        return { id: l.id, lineNumber: l.lineNumber, wording: l.originalProductDescription, code, quantity: l.requestedQuantity.toString(), unit: l.requestedUnitCode, price, customerPrice: str(l.customerUnitPrice), unlinked: code !== null && !l.product, agreed: l.priceCheck !== null, match: matchLine(l.originalProductDescription, code, price, { index: ctx.index, invoiced, priceOf, alias }) };
      }),
      invoiceLines: mine.flatMap((i) => i.lines.filter((l) => l.matchedOrderId === o.id || (l.matchedOrderId === null && i.assignedOrderId === o.id)).map((l) => ({
        id: l.id, invoice: i.sapDocNum, orderLineId: l.matchedOrderLineId, settled: l.matchStatus === "CANNOT_LINK", code: l.sapItemCode ?? "", description: l.sapItemDescription ?? "", quantity: l.quantityInvoiced.toString(), unit: l.unitOfMeasure,
        price: pricePaid({ unitPrice: str(l.unitPrice), vat: str(l.taxAmount), discount: str(l.discount), gross: str(l.grossAmount), quantity: l.quantityInvoiced.toString() }),
      }))),
    }, catalogue, { product: (code) => { const p = ctx.index.byCode.get(code); return p ? { description: p.name, unit: p.unit ?? "" } : undefined; }, price: (code) => mineByCode?.get(code) });
    return { id: o.id, reference: o.reference, customerId: o.customerId, customerName: o.customer.name, comparable: (COMPARABLE_STATUSES as readonly string[]).includes(o.status) && o.comparedAt === null, invoiceIds: mine.map((i) => i.id), ...plan };
  });
}

export const planOrders = (cat: Catalogue, ctx: OrderContext) => planFor(prisma, {}, cat, ctx);

/** Saves each order in its own transaction, planned again under the order's lock so a change made meanwhile is never overwritten. */
export async function applyOrders(plans: readonly OrderPlan[], cat: Catalogue, ctx: OrderContext, actorId: string): Promise<{ orders: number; lines: number; matched: number; failed: string[] }> {
  const out = { orders: 0, lines: 0, matched: 0, failed: [] as string[] };
  const products = new Map((await prisma.product.findMany({ where: { sapItemCode: { in: [...new Set(plans.flatMap((p) => p.fixes.map((f) => f.code)))] } }, select: { id: true, sapItemCode: true } })).map((p) => [p.sapItemCode, p.id]));
  for (const { id, reference } of plans.filter((p) => p.fixes.length > 0)) {
    try {
      const done = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${id} FOR UPDATE`;
        const plan = (await planFor(tx, { id }, cat, ctx))[0];
        if (!plan) return { lines: 0, matched: 0 };
        const relinked = plan.fixes.filter((f) => f.relinkFrom !== null);
        for (const f of plan.fixes) {
          const productId = products.get(f.code);
          if (f.relinkFrom !== null && !productId) throw new Error(`product ${f.code} was not found`);
          const line = await tx.orderLine.findUniqueOrThrow({ where: { id: f.lineId }, select: { productId: true, sapItemCodeSnapshot: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, unitCost: true, unitCostSource: true } });
          const data: Prisma.OrderLineUncheckedUpdateInput = {};
          if (f.relinkFrom !== null) { data.productId = productId!; data.sapItemCodeSnapshot = f.code; }
          if (f.unit) data.requestedUnitCode = f.unit;
          if (f.price) data.approvedUnitPrice = new Prisma.Decimal(f.price); // the price the customer wrote stays in customerUnitPrice
          // A buying cost belongs to one product in one kind of unit: look it up again when either changes.
          const costProduct = f.relinkFrom !== null ? productId! : line.productId;
          if (f.relinkFrom !== null || (f.unit && !costUnitMatches(line.requestedUnitCode, f.unit))) {
            const cost = costProduct ? costForLine(await resolveProductCosts(tx, [costProduct], "USD", new Date()), costProduct, f.unit ?? line.requestedUnitCode) : null;
            data.unitCost = cost === null ? null : new Prisma.Decimal(cost);
            data.unitCostSource = cost === null ? null : "BUYING_COST";
          }
          await tx.orderLine.update({ where: { id: f.lineId }, data });
          if (f.relinkFrom !== null) await recordProductAlias(tx, { rawText: f.wording, productId: productId!, customerId: plan.customerId, createdById: actorId });
          await tx.auditEvent.create({ data: { actorId, action: "ORDER_LINE_CORRECTED_FROM_SAP_INVOICE", entityType: "OrderLine", entityId: f.lineId, beforeData: { productId: line.productId, sapItemCodeSnapshot: line.sapItemCodeSnapshot, requestedUnitCode: line.requestedUnitCode, approvedUnitPrice: str(line.approvedUnitPrice), customerUnitPrice: str(line.customerUnitPrice), unitCost: str(line.unitCost), unitCostSource: line.unitCostSource }, afterData: { orderId: id, orderReference: reference, lineNumber: f.lineNumber, sapItemCode: f.code, unit: f.unit, price: f.price, relinkedFrom: f.relinkFrom, proof: f.proof } } });
        }
        let matched = 0;
        if (relinked.length > 0 && plan.comparable) for (const invoiceId of plan.invoiceIds) {
          matched += (await runAutoMatchForInvoice(tx, invoiceId, actorId, reference)).matchedCount;
          await recomputeInvoiceHeaderStatus(tx, invoiceId);
        }
        return { lines: plan.fixes.length, matched };
      }, { maxWait: 15_000, timeout: 60_000 });
      if (done.lines > 0) out.orders++;
      out.lines += done.lines;
      out.matched += done.matched;
    } catch (error) {
      out.failed.push(`${reference}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
}
