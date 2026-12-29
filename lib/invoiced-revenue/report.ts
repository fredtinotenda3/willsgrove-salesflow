import "server-only";
import { inOrderUnits, orderUnitsPerInvoiced } from "@/lib/invoice-differences/order-units";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveProductCosts, costForLine } from "@/lib/order-cost-resolution";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import type { DifferenceReason } from "@/lib/invoice-differences/core";
import { listDifferences } from "@/lib/invoice-differences/service";
import {
  bucketLost,
  categoryForInvoicingReason,
  classifyInvoice,
  comparePrice,
  grossProfit,
  NOT_COMPARED_LABELS,
  type GrossProfit,
  type InvoiceSource,
  type LostBucket,
  type LostEntry,
  type PriceComparison,
  type RevenueBasis,
} from "./core";

/**
 * Milestone 53 -- the invoiced revenue report (server). One read of the period's SAP invoices, classified by
 * lib/invoiced-revenue/core.ts, then grouped by currency (never added across currencies). Gross profit is computed
 * only when the caller holds the prices permission -- it is not computed and not returned otherwise, so nothing
 * leaks through the page, the export or any later caller. Demo data is excluded unless asked for.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
/** One report reads at most this many invoices; the page says when it is cut off. */
export const MAX_INVOICES = 5000;
/** Price-variance lines listed (largest differences first); every line still counts in the totals. */
export const MAX_VARIANCE_ROWS = 200;

const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();
const currencyOf = (c: string | null | undefined) => norm(c) || "NOT RECORDED";

/** Harare (UTC+2, no daylight saving) day boundaries for timestamp columns. */
export function harareRange(from: string, to: string): { gte: Date; lt: Date } {
  const end = new Date(`${to}T00:00:00+02:00`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { gte: new Date(`${from}T00:00:00+02:00`), lt: end };
}
const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);

export type CurrencyRevenue = {
  currency: string;
  actual: { invoices: number; net: string; vat: string; gross: string; verifiedUploads: number; sapImports: number };
  unconfirmed: { invoices: number; value: string };
  recorded: { invoices: number; value: string };
  creditNotes: { count: number; amount: string };
  cancelled: number;
};

export type CustomerRevenue = { currency: string; customer: string; customerId: string | null; invoices: number; net: string };
export type ProductRevenue = { currency: string; code: string | null; description: string; lines: number; quantity: string | null; unit: string | null; net: string };

export type VarianceRow = {
  invoiceId: string;
  lineId: string;
  sapDocNum: string;
  invoiceDate: string | null;
  customer: string;
  orderId: string | null;
  orderReference: string | null;
  code: string | null;
  description: string;
  quantity: string;
  unit: string | null;
  currency: string;
  comparison: Extract<PriceComparison, { compared: true }>;
  priceListPrice: string | null;
};

export type VarianceSummary = {
  currency: string;
  compared: number;
  same: number;
  below: { lines: number; value: string };
  above: { lines: number; value: string };
  notCompared: Partial<Record<Extract<PriceComparison, { compared: false }>["why"], number>>;
};

export type CurrencyProfit = GrossProfit & { currency: string; frozenOnOrder: number; fromBuyingCosts: number; invoicesWithoutLineValues: number };

/** One invoice line with a known net value, for the CSV export. Cost columns are null unless the caller may see costs. */
export type ExportLine = {
  sapDocNum: string;
  invoiceDate: string | null;
  source: InvoiceSource;
  customer: string;
  currency: string;
  code: string | null;
  description: string;
  quantity: string;
  unit: string | null;
  net: string;
  orderReference: string | null;
  orderUnitPrice: string | null;
  invoicedUnitPrice: string | null;
  differencePerUnit: string | null;
  difference: string | null;
  priceCheck: string;
  unitCost: string | null;
  cost: string | null;
  grossProfit: string | null;
};

export type InvoicedRevenueReport = {
  from: string;
  to: string;
  truncated: boolean;
  revenue: CurrencyRevenue[];
  customers: CustomerRevenue[];
  products: ProductRevenue[];
  variance: { summary: VarianceSummary[]; rows: VarianceRow[] };
  /** Null unless the caller may see costs. */
  profit: CurrencyProfit[] | null;
  lost: { buckets: LostBucket[]; reasonsWithoutQuantity: number; unresolvedLines: number };
  basisCounts: Record<RevenueBasis, number>;
  /** Only when asked for (the export). */
  lines?: ExportLine[];
};

type ReportOptions = { from: string; to: string; includeDemo?: boolean; canSeeCosts: boolean; withLines?: boolean };

export async function getInvoicedRevenueReport(opts: ReportOptions): Promise<InvoicedRevenueReport> {
  const demo = opts.includeDemo ? {} : { isDemo: false as const };
  const invoiceDate = { gte: dateOnly(opts.from), lte: dateOnly(opts.to) };

  const [invoiceRows, creditNotes] = await Promise.all([
    prisma.sapInvoice.findMany({
      where: { invoiceDate, ...demo },
      orderBy: [{ invoiceDate: "asc" }, { sapDocNum: "asc" }],
      take: MAX_INVOICES + 1,
      select: {
        id: true,
        sapDocNum: true,
        source: true,
        invoiceDate: true,
        currencyCode: true,
        subtotal: true,
        taxTotal: true,
        total: true,
        isCancelledOrReversed: true,
        customerName: true,
        matchedCustomer: { select: { id: true, name: true } },
        lines: {
          orderBy: { lineNumber: "asc" },
          select: {
            id: true,
            sapItemCode: true,
            sapItemDescription: true,
            quantityInvoiced: true,
            unitOfMeasure: true,
            lineTotal: true,
            netAmount: true,
            matchedOrderLine: {
              select: {
                id: true,
                requestedUnitCode: true,
                approvedUnitPrice: true,
                customerUnitPrice: true,
                unitCost: true,
                productId: true,
                originalProductDescription: true,
                order: { select: { id: true, reference: true, currency: true, customerId: true } },
              },
            },
          },
        },
      },
    }),
    prisma.creditNote.findMany({ where: { creditNoteDate: invoiceDate, ...demo }, select: { currencyCode: true, amount: true } }),
  ]);
  const truncated = invoiceRows.length > MAX_INVOICES;
  const invoices = invoiceRows.slice(0, MAX_INVOICES);

  const basisCounts: Record<RevenueBasis, number> = { ACTUAL: 0, UNCONFIRMED: 0, RECORDED: 0 };
  const revenue = new Map<string, { r: CurrencyRevenue; net: Prisma.Decimal; vat: Prisma.Decimal; gross: Prisma.Decimal; unc: Prisma.Decimal; rec: Prisma.Decimal }>();
  const slot = (currency: string) => {
    let s = revenue.get(currency);
    if (!s) {
      s = {
        r: { currency, actual: { invoices: 0, net: "0.00", vat: "0.00", gross: "0.00", verifiedUploads: 0, sapImports: 0 }, unconfirmed: { invoices: 0, value: "0.00" }, recorded: { invoices: 0, value: "0.00" }, creditNotes: { count: 0, amount: "0.00" }, cancelled: 0 },
        net: ZERO, vat: ZERO, gross: ZERO, unc: ZERO, rec: ZERO,
      };
      revenue.set(currency, s);
    }
    return s;
  };

  const customers = new Map<string, { c: CustomerRevenue; net: Prisma.Decimal }>();
  const products = new Map<string, { p: ProductRevenue; net: Prisma.Decimal; qty: Prisma.Decimal | null; units: Set<string> }>();
  type LineCtx = { inv: (typeof invoices)[number]; line: (typeof invoices)[number]["lines"][number]; net: Prisma.Decimal; currency: string };
  const netLines: LineCtx[] = [];
  const invoicesWithoutLineValues = new Map<string, number>();

  for (const inv of invoices) {
    const currency = currencyOf(inv.currencyCode);
    const s = slot(currency);
    if (inv.isCancelledOrReversed) {
      s.r.cancelled += 1;
      continue;
    }
    const b = classifyInvoice({ source: inv.source as InvoiceSource, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, lines: inv.lines });
    basisCounts[b.basis] += 1;
    if (b.basis === "RECORDED") {
      s.r.recorded.invoices += 1;
      s.rec = s.rec.plus(D(b.storedValue ?? 0));
      continue;
    }
    if (b.basis === "UNCONFIRMED") {
      s.r.unconfirmed.invoices += 1;
      s.unc = s.unc.plus(D(b.storedValue ?? 0));
      continue;
    }
    s.r.actual.invoices += 1;
    if (inv.source === "DOCUMENT_UPLOAD") s.r.actual.verifiedUploads += 1;
    else s.r.actual.sapImports += 1;
    s.net = s.net.plus(D(b.net!));
    s.vat = s.vat.plus(D(b.vat!));
    s.gross = s.gross.plus(D(b.gross!));

    const customer = inv.matchedCustomer?.name ?? inv.customerName ?? "Customer not recorded";
    const ckey = `${currency}|${inv.matchedCustomer?.id ?? customer}`;
    const c = customers.get(ckey) ?? { c: { currency, customer, customerId: inv.matchedCustomer?.id ?? null, invoices: 0, net: "0.00" }, net: ZERO };
    c.c.invoices += 1;
    c.net = c.net.plus(D(b.net!));
    customers.set(ckey, c);

    if (!b.lineNetKnown) {
      invoicesWithoutLineValues.set(currency, (invoicesWithoutLineValues.get(currency) ?? 0) + 1);
      continue;
    }
    for (const line of inv.lines) {
      const net = D((line.netAmount ?? line.lineTotal)!);
      netLines.push({ inv, line, net, currency });
      const code = line.sapItemCode?.trim() || null;
      const pkey = `${currency}|${code ?? `desc:${(line.sapItemDescription ?? "").toLowerCase()}`}`;
      const p = products.get(pkey) ?? { p: { currency, code, description: line.sapItemDescription ?? line.matchedOrderLine?.originalProductDescription ?? "—", lines: 0, quantity: null, unit: null, net: "0.00" }, net: ZERO, qty: ZERO, units: new Set<string>() };
      p.p.lines += 1;
      p.net = p.net.plus(net);
      p.units.add(norm(line.unitOfMeasure) || "—");
      p.qty = p.qty === null ? null : p.qty.plus(D(line.quantityInvoiced));
      products.set(pkey, p);
    }
  }
  for (const cn of creditNotes) {
    const s = slot(currencyOf(cn.currencyCode));
    s.r.creditNotes.count += 1;
    s.r.creditNotes.amount = D(s.r.creditNotes.amount).plus(D(cn.amount)).toFixed(2);
  }

  // --- price variance (lines with a known net value)
  const varianceSummary = new Map<string, { s: VarianceSummary; below: Prisma.Decimal; above: Prisma.Decimal }>();
  const varianceAll: VarianceRow[] = [];
  for (const { inv, line, net, currency } of netLines) {
    const ol = line.matchedOrderLine;
    const cmp = comparePrice({
      invoicedQuantity: own(line).quantity,
      invoicedNet: net,
      invoiceUnit: own(line).unit,
      invoiceCurrency: inv.currencyCode,
      orderLine: ol ? { unit: ol.requestedUnitCode, currency: ol.order.currency, unitPrice: ol.approvedUnitPrice ?? ol.customerUnitPrice } : null,
    });
    const v = varianceSummary.get(currency) ?? { s: { currency, compared: 0, same: 0, below: { lines: 0, value: "0.00" }, above: { lines: 0, value: "0.00" }, notCompared: {} }, below: ZERO, above: ZERO };
    if (!cmp.compared) {
      v.s.notCompared[cmp.why] = (v.s.notCompared[cmp.why] ?? 0) + 1;
    } else {
      v.s.compared += 1;
      if (cmp.direction === "SAME") v.s.same += 1;
      else if (cmp.direction === "BELOW") {
        v.s.below.lines += 1;
        v.below = v.below.plus(D(cmp.value));
      } else {
        v.s.above.lines += 1;
        v.above = v.above.plus(D(cmp.value));
      }
      if (cmp.direction !== "SAME") {
        varianceAll.push({
          invoiceId: inv.id,
          lineId: line.id,
          sapDocNum: inv.sapDocNum,
          invoiceDate: inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : null,
          customer: inv.matchedCustomer?.name ?? inv.customerName ?? "Customer not recorded",
          orderId: ol?.order.id ?? null,
          orderReference: ol?.order.reference ?? null,
          code: line.sapItemCode,
          description: line.sapItemDescription ?? ol?.originalProductDescription ?? "—",
          quantity: D(line.quantityInvoiced).toString(),
          unit: line.unitOfMeasure,
          currency,
          comparison: cmp,
          priceListPrice: null,
        });
      }
    }
    v.s.below.value = v.below.toFixed(2);
    v.s.above.value = v.above.toFixed(2);
    varianceSummary.set(currency, v);
  }
  varianceAll.sort((a, b) => D(b.comparison.value).abs().comparedTo(D(a.comparison.value).abs()));
  const varianceRows = varianceAll.slice(0, MAX_VARIANCE_ROWS);
  await attachPriceListPrices(varianceRows, netLines);

  // --- gross profit (prices permission only)
  let profit: CurrencyProfit[] | null = null;
  let costByLine = new Map<string, string>();
  if (opts.canSeeCosts) ({ profit, costByLine } = await computeProfit(netLines, invoicesWithoutLineValues));

  // --- lost-sales categories
  const lost = await loadLost(opts, demo);

  return {
    from: opts.from,
    to: opts.to,
    truncated,
    revenue: [...revenue.values()]
      .map((s) => ({ ...s.r, actual: { ...s.r.actual, net: s.net.toFixed(2), vat: s.vat.toFixed(2), gross: s.gross.toFixed(2) }, unconfirmed: { ...s.r.unconfirmed, value: s.unc.toFixed(2) }, recorded: { ...s.r.recorded, value: s.rec.toFixed(2) } }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
    customers: [...customers.values()].map((c) => ({ ...c.c, net: c.net.toFixed(2) })).sort((a, b) => a.currency.localeCompare(b.currency) || D(b.net).comparedTo(D(a.net))),
    products: [...products.values()]
      .map((p) => ({ ...p.p, net: p.net.toFixed(2), quantity: p.units.size === 1 && p.qty ? p.qty.toString() : null, unit: p.units.size === 1 ? [...p.units][0]! : null }))
      .sort((a, b) => a.currency.localeCompare(b.currency) || D(b.net).comparedTo(D(a.net))),
    variance: { summary: [...varianceSummary.values()].map((v) => v.s).sort((a, b) => a.currency.localeCompare(b.currency)), rows: varianceRows },
    profit,
    lost,
    basisCounts,
    ...(opts.withLines ? { lines: exportLines(netLines, opts.canSeeCosts ? costByLine : null) } : {}),
  };
}

function exportLines(
  netLines: { inv: { sapDocNum: string; invoiceDate: Date | null; source: string; currencyCode: string | null; customerName: string | null; matchedCustomer: { name: string } | null }; line: { id: string; sapItemCode: string | null; sapItemDescription: string | null; quantityInvoiced: Prisma.Decimal; unitOfMeasure: string | null; matchedOrderLine: { requestedUnitCode: string; approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null; originalProductDescription: string; order: { reference: string; currency: string } } | null }; net: Prisma.Decimal; currency: string }[],
  costByLine: Map<string, string> | null
): ExportLine[] {
  return netLines.map(({ inv, line, net, currency }) => {
    const ol = line.matchedOrderLine;
    const cmp = comparePrice({
      invoicedQuantity: own(line).quantity,
      invoicedNet: net,
      invoiceUnit: own(line).unit,
      invoiceCurrency: inv.currencyCode,
      orderLine: ol ? { unit: ol.requestedUnitCode, currency: ol.order.currency, unitPrice: ol.approvedUnitPrice ?? ol.customerUnitPrice } : null,
    });
    const unitCost = costByLine?.get(line.id) ?? null;
    const cost = unitCost !== null ? D(unitCost).times(line.quantityInvoiced) : null;
    return {
      sapDocNum: inv.sapDocNum,
      invoiceDate: inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : null,
      source: inv.source as InvoiceSource,
      customer: inv.matchedCustomer?.name ?? inv.customerName ?? "Customer not recorded",
      currency,
      code: line.sapItemCode,
      description: line.sapItemDescription ?? ol?.originalProductDescription ?? "",
      quantity: D(line.quantityInvoiced).toString(),
      unit: line.unitOfMeasure,
      net: net.toFixed(2),
      orderReference: ol?.order.reference ?? null,
      orderUnitPrice: cmp.compared ? cmp.orderUnitPrice : null,
      invoicedUnitPrice: cmp.compared ? cmp.invoicedUnitPrice : D(line.quantityInvoiced).greaterThan(0) ? net.dividedBy(line.quantityInvoiced).toFixed(4) : null,
      differencePerUnit: cmp.compared ? cmp.perUnit : null,
      difference: cmp.compared ? cmp.value : null,
      priceCheck: cmp.compared ? (cmp.direction === "SAME" ? "at order price" : cmp.direction === "BELOW" ? "below order price" : "above order price") : `not compared: ${NOT_COMPARED_LABELS[cmp.why]}`,
      unitCost: costByLine ? unitCost : null,
      cost: costByLine && cost ? cost.toFixed(2) : null,
      grossProfit: costByLine && cost ? net.minus(cost).toFixed(2) : null,
    };
  });
}

/** Price list price in effect on the invoice date, for the listed variance rows only (one lookup per customer and date). */
async function attachPriceListPrices(rows: VarianceRow[], netLines: { line: { id: string; matchedOrderLine: { productId: string | null; order: { customerId: string } } | null } }[]) {
  if (rows.length === 0) return;
  const byInvoiceLine = new Map<string, { productId: string | null; customerId: string | null }>();
  for (const l of netLines) byInvoiceLine.set(l.line.id, { productId: l.line.matchedOrderLine?.productId ?? null, customerId: l.line.matchedOrderLine?.order.customerId ?? null });
  const groups = new Map<string, { customerId: string; date: string; productIds: Set<string> }>();
  for (const r of rows) {
    const ref = byInvoiceLine.get(r.lineId);
    if (!ref?.productId || !ref.customerId || !r.invoiceDate) continue;
    const key = `${ref.customerId}|${r.invoiceDate}`;
    const g = groups.get(key) ?? { customerId: ref.customerId, date: r.invoiceDate, productIds: new Set<string>() };
    g.productIds.add(ref.productId);
    groups.set(key, g);
  }
  const prices = new Map<string, { price: string; currency: string | null }>();
  for (const [key, g] of groups) {
    const resolved = await resolveCustomerPriceListPrices(prisma, g.customerId, [...g.productIds], new Date(`${g.date}T12:00:00+02:00`));
    for (const [productId, price] of resolved.priceByProductId) prices.set(`${key}|${productId}`, { price, currency: resolved.currencyCode });
  }
  for (const r of rows) {
    const ref = byInvoiceLine.get(r.lineId);
    if (!ref?.productId || !ref.customerId || !r.invoiceDate) continue;
    const hit = prices.get(`${ref.customerId}|${r.invoiceDate}|${ref.productId}`);
    if (hit && currencyOf(hit.currency) === r.currency) r.priceListPrice = D(hit.price).toFixed(4);
  }
}

/** An invoice line in its order line's unit (M77). */
const own = (l: { quantityInvoiced: Prisma.Decimal; unitOfMeasure: string | null; sapItemDescription: string | null; matchedOrderLine: { requestedUnitCode: string } | null }) =>
  inOrderUnits({ quantity: l.quantityInvoiced, unit: l.unitOfMeasure, description: l.sapItemDescription }, l.matchedOrderLine?.requestedUnitCode ?? null);

async function computeProfit(
  netLines: { inv: { invoiceDate: Date | null; currencyCode: string | null }; line: { id: string; quantityInvoiced: Prisma.Decimal; unitOfMeasure: string | null; sapItemCode: string | null; sapItemDescription: string | null; matchedOrderLine: { requestedUnitCode: string; unitCost: Prisma.Decimal | null; productId: string | null; order: { currency: string } } | null }; net: Prisma.Decimal; currency: string }[],
  invoicesWithoutLineValues: Map<string, number>
): Promise<{ profit: CurrencyProfit[]; costByLine: Map<string, string> }> {
  // Product ids for lines without a cost frozen on their order line: by the order line's product, else by SAP code.
  const codes = [...new Set(netLines.map((l) => l.line.sapItemCode?.trim()).filter((c): c is string => Boolean(c)))];
  const byCode = new Map((codes.length ? await prisma.product.findMany({ where: { sapItemCode: { in: codes } }, select: { id: true, sapItemCode: true } }) : []).map((p) => [p.sapItemCode, p.id]));

  type Need = { currency: string; date: string; productId: string };
  const frozen = (l: (typeof netLines)[number]) => {
    const ol = l.line.matchedOrderLine;
    if (!ol || ol.unitCost === null) return null;
    if (norm(ol.order.currency) !== l.currency) return null;
    // M77: an 18 kg box costs 18 times the order line's cost per kg.
    const mine = own(l.line);
    if (norm(mine.unit) !== "" && norm(mine.unit) !== norm(ol.requestedUnitCode)) return null;
    return ol.unitCost.times(orderUnitsPerInvoiced({ unit: l.line.unitOfMeasure, description: l.line.sapItemDescription }, ol.requestedUnitCode));
  };
  const needs: Need[] = [];
  for (const l of netLines) {
    if (frozen(l) !== null || !l.inv.invoiceDate) continue;
    const productId = l.line.matchedOrderLine?.productId ?? (l.line.sapItemCode ? byCode.get(l.line.sapItemCode.trim()) ?? null : null);
    if (productId) needs.push({ currency: l.currency, date: l.inv.invoiceDate.toISOString().slice(0, 10), productId });
  }
  const costMaps = new Map<string, Awaited<ReturnType<typeof resolveProductCosts>>>();
  const groups = new Map<string, Set<string>>();
  for (const n of needs) groups.set(`${n.currency}|${n.date}`, (groups.get(`${n.currency}|${n.date}`) ?? new Set()).add(n.productId));
  for (const [key, ids] of groups) {
    const [currency, date] = key.split("|") as [string, string];
    costMaps.set(key, await resolveProductCosts(prisma, [...ids], currency, new Date(`${date}T23:59:59+02:00`)));
  }

  const costByLine = new Map<string, string>();
  const per = new Map<string, { lines: { net: Prisma.Decimal; quantity: Prisma.Decimal; unitCost: Prisma.Decimal.Value | null }[]; frozen: number; buying: number }>();
  for (const l of netLines) {
    const p = per.get(l.currency) ?? { lines: [], frozen: 0, buying: 0 };
    let unitCost: Prisma.Decimal.Value | null = frozen(l);
    if (unitCost !== null) p.frozen += 1;
    else if (l.inv.invoiceDate) {
      const productId = l.line.matchedOrderLine?.productId ?? (l.line.sapItemCode ? byCode.get(l.line.sapItemCode.trim()) ?? null : null);
      const map = costMaps.get(`${l.currency}|${l.inv.invoiceDate.toISOString().slice(0, 10)}`);
      const c = map && productId ? costForLine(map, productId, l.line.unitOfMeasure ?? l.line.matchedOrderLine?.requestedUnitCode ?? "") : null;
      if (c !== null) {
        unitCost = c;
        p.buying += 1;
      }
    }
    if (unitCost !== null) costByLine.set(l.line.id, D(unitCost).toFixed(4));
    p.lines.push({ net: l.net, quantity: l.line.quantityInvoiced, unitCost });
    per.set(l.currency, p);
  }
  const currencies = new Set([...per.keys(), ...invoicesWithoutLineValues.keys()]);
  const profit = [...currencies]
    .sort()
    .map((currency) => {
      const p = per.get(currency) ?? { lines: [], frozen: 0, buying: 0 };
      const gp = grossProfit(p.lines);
      const without = invoicesWithoutLineValues.get(currency) ?? 0;
      return { ...gp, complete: gp.complete && without === 0, currency, frozenOnOrder: p.frozen, fromBuyingCosts: p.buying, invoicesWithoutLineValues: without };
    });
  return { profit, costByLine };
}

async function loadLost(opts: ReportOptions, demo: { isDemo?: false }): Promise<InvoicedRevenueReport["lost"]> {
  const range = harareRange(opts.from, opts.to);
  const [demands, reasons, differences] = await Promise.all([
    prisma.unfulfilledDemand.findMany({
      // M57: a shortfall recorded at the invoice comparison is counted below from its reason (LOST_AT_INVOICING),
      // never a second time here as a picking loss.
      where: { createdAt: range, status: { not: "SUPERSEDED" }, source: "PICKING", ...demo },
      select: {
        status: true,
        orderLineId: true,
        cancelledQuantity: true,
        substitutedQuantity: true,
        confirmedLostQuantity: true,
        outstandingQuantity: true,
        estimatedUnitPrice: true,
        orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, order: { select: { currency: true } } } },
      },
    }),
    prisma.orderLineInvoiceDifference.findMany({
      where: { createdAt: range, order: demo.isDemo === false ? { isDemo: false } : {} },
      orderBy: { createdAt: "desc" },
      select: {
        orderLineId: true,
        reason: true,
        pickedQuantity: true,
        invoicedQuantity: true,
        orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, requestedQuantity: true, order: { select: { currency: true, sentToInvoicingAt: true } } } },
      },
    }),
    listDifferences().catch(() => null),
  ]);

  const latestReason = new Map<string, (typeof reasons)[number]>();
  for (const r of reasons) if (!latestReason.has(r.orderLineId)) latestReason.set(r.orderLineId, r);

  const lineIds = [...new Set([...demands.map((d) => d.orderLineId), ...latestReason.keys()])];
  const invoicedPrice = await invoicedUnitPrices(lineIds);

  const entries: LostEntry[] = [];
  for (const d of demands) {
    const currency = d.orderLine.order.currency;
    const orderUnitPrice = d.estimatedUnitPrice ?? d.orderLine.approvedUnitPrice ?? d.orderLine.customerUnitPrice;
    const base = { currency, invoicedUnitPrice: invoicedPrice.get(d.orderLineId) ?? null, orderUnitPrice };
    entries.push({ ...base, category: "LOST_AT_PICKING", quantity: d.confirmedLostQuantity });
    entries.push({ ...base, category: "CUSTOMER_CANCELLED", quantity: d.cancelledQuantity });
    entries.push({ ...base, category: "SUBSTITUTED", quantity: d.substitutedQuantity });
    if (d.status === "PENDING_DECISION" || d.status === "AWAITING_SUPPLY") entries.push({ ...base, category: "AWAITING_DECISION", quantity: d.outstandingQuantity });
  }
  let reasonsWithoutQuantity = 0;
  for (const r of latestReason.values()) {
    // M57: an invoice-first order is compared with what was ORDERED (nothing is picked in SalesFlow).
    const base = r.pickedQuantity ?? (r.orderLine.order.sentToInvoicingAt ? r.orderLine.requestedQuantity : null);
    if (base === null) {
      reasonsWithoutQuantity += 1;
      continue;
    }
    entries.push({
      category: categoryForInvoicingReason(r.reason as DifferenceReason),
      currency: r.orderLine.order.currency,
      quantity: D(base).minus(D(r.invoicedQuantity)),
      invoicedUnitPrice: invoicedPrice.get(r.orderLineId) ?? null,
      orderUnitPrice: r.orderLine.approvedUnitPrice ?? r.orderLine.customerUnitPrice,
    });
  }
  return { buckets: bucketLost(entries), reasonsWithoutQuantity, unresolvedLines: differences?.rows.length ?? 0 };
}

/** orderLineId -> net unit price from the newest ACTUAL invoice line (with a known net value) matched to it. */
async function invoicedUnitPrices(orderLineIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (orderLineIds.length === 0) return out;
  const invoices = await prisma.sapInvoice.findMany({
    where: { isCancelledOrReversed: false, lines: { some: { matchedOrderLineId: { in: orderLineIds } } } },
    orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
    select: { source: true, subtotal: true, taxTotal: true, total: true, lines: { select: { matchedOrderLineId: true, matchedOrderLine: { select: { requestedUnitCode: true } }, sapItemDescription: true, unitOfMeasure: true, quantityInvoiced: true, lineTotal: true, netAmount: true } } },
  });
  const wanted = new Set(orderLineIds);
  for (const inv of invoices) {
    const b = classifyInvoice({ source: inv.source as InvoiceSource, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, lines: inv.lines });
    if (b.basis !== "ACTUAL" || !b.lineNetKnown) continue;
    for (const l of inv.lines) {
      if (!l.matchedOrderLineId || !wanted.has(l.matchedOrderLineId) || D(l.quantityInvoiced).lessThanOrEqualTo(0)) continue;
      out.set(l.matchedOrderLineId, D((l.netAmount ?? l.lineTotal)!).dividedBy(own(l).quantity).toFixed(4));
    }
  }
  return out;
}
