import { Prisma } from "@prisma/client";
import { allocateTripCost, type AllocationOrder } from "@/lib/trips/allocation";
import type { CostAllocationMethodValue } from "@/lib/trips/constants";

/**
 * Milestone 19 -- Contribution per trip and per invoice (pure).
 *
 *   Contribution = TSP - TPP - write-offs - trip cost
 *
 *   TSP         total selling price: accepted quantity x approved price once
 *               delivered (dispatched quantity before), prices as entered
 *               (no VAT adjustment)
 *   TPP         total purchase price: the same quantity x that product's own
 *               unit cost, line by line, in the line's own unit. Products are
 *               never averaged and units are never converted.
 *   write-offs  rejected goods that staff recorded as thrown away: written-off
 *               quantity x unit cost. Rejected goods that were resold or put
 *               back in stock cost nothing; until staff record which happened
 *               the goods are treated as back in stock and flagged.
 *   trip cost   the trip's cash: the advance (provisional) until the trip is
 *               settled, then the actual spend (fuel, tolls, allowances and
 *               any other cash spend), counted once and shared across the
 *               invoices it carried (per drop, then by value by default).
 *
 * This is a CONTRIBUTION, not full profit: overheads (truck depreciation,
 * insurance, driver pay beyond the allowance, warehouse costs) and any
 * other cost lines entered on the trip are NOT included. Other cost lines
 * are reported beside it as a memo, never silently dropped.
 *
 * USD only: an order priced in another currency is left out and counted.
 * A missing cost is never zero: the complete figure appears only when every
 * line is priced and costed; otherwise "contribution on costed lines" is shown,
 * clearly labelled partial, with the number of lines missing a cost.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = new Prisma.Decimal(0);
export const CONTRIBUTION_CURRENCY = "USD";

export type UnitCost =
  | {
      status: "COSTED";
      unitCost: string;
      /** The date of the cost used: the product cost's effective date, or the day the order line's own cost was entered. */
      costDate: string;
      /** Where the cost came from. Absent = a dated product cost. ORDER_LINE = the cost frozen on the order line (typed or fetched when the order was made). */
      source?: "PRODUCT_COST" | "ORDER_LINE";
    }
  | { status: "COST_NOT_LOADED" }
  | { status: "UNIT_MISMATCH"; costUnit: string; lineUnit: string; costDate: string };

export type ContribLineInput = {
  /** Milestone 33: the order line, so a line that needs fixing can be linked to. Optional for older callers. */
  orderLineId?: string;
  productId: string | null;
  productName: string;
  unit: string;
  /** Accepted quantity once delivered, else the dispatched quantity. */
  quantity: string;
  unitPrice: string | null;
  delivered: boolean;
  rejectedQuantity: string;
  /** Rejected goods: has staff recorded what happened, and how much was thrown away? */
  disposition: { recorded: boolean; writtenOffQuantity: string };
  unitCost: UnitCost;
};

export type ContribOrderInput = {
  orderId: string;
  reference: string;
  customerId: string;
  customerName: string;
  currency: string;
  stopKey: string;
  lines: ContribLineInput[];
};

export type CostBreakdownLine = { label: string; amount: string };

export type ContribTripInput = {
  tripId: string;
  reference: string;
  status: string;
  /** YYYY-MM-DD the costs are read as of (departure date, else today). */
  date: string;
  allocationMethod: CostAllocationMethodValue;
  /** USD trip cash and truck hire: null when neither is recorded. */
  tripCost: { total: string; basis: "ADVANCE" | "ACTUAL"; breakdown: CostBreakdownLine[]; settledWithoutSpend?: boolean; /** M72: only the hire of the truck is recorded; no cash was given and no spend entered. */ hireOnly?: boolean } | null;
  /** USD cost lines entered on the trip (standard running cost etc.). Not part of the contribution; reported as a memo. */
  excludedCostLinesUsd: string | null;
  otherCostCurrencies: string[];
  /**
   * USD advance issued minus cash spent minus cash returned, once the trip is settled. A figure other than zero means cash
   * went out that nobody accounted for (or the crew spent their own money), so the settled trip cost may be wrong.
   * Reported beside the contribution, never added to it.
   */
  settlementUnaccountedUsd?: string | null;
  orders: ContribOrderInput[];
};

export type ContributionStatus = "COMPLETE" | "PARTIAL" | "NOT_COMPUTED";

/**
 * Milestone 33 -- one order line that keeps the trip result from being complete, with what is missing and why,
 * so the screen can list it and link to the order instead of a vague "some lines lack a cost".
 */
export type LineFix = {
  orderId: string;
  reference: string;
  customerName: string;
  orderLineId: string | null;
  productId: string | null;
  productName: string;
  unit: string;
  missingPrice: boolean;
  missingCost: boolean;
  /** Plain words: what is wrong with the cost (not loaded, or loaded per a different unit). Null when only the price is missing. */
  costReason: string | null;
};

function costReason(l: ContribLineInput): string | null {
  if (l.unitCost.status === "COST_NOT_LOADED") return "No buying cost on file and none on the order line";
  if (l.unitCost.status === "UNIT_MISMATCH") return `Buying cost is per ${l.unitCost.costUnit}, but the line is sold per ${l.unitCost.lineUnit}: enter the cost per ${l.unitCost.lineUnit} on the order line`;
  return null;
}
export type PartialContribution = { amount: string; costedLines: number; totalLines: number; missingCostLines: number };

export type OrderContribution = {
  tripId: string;
  orderId: string;
  reference: string;
  customerId: string;
  customerName: string;
  stopKey: string;
  status: ContributionStatus;
  /** Null when any line has no approved price. */
  tsp: string | null;
  /** Null unless every line is costed. */
  tpp: string | null;
  /** Written-off goods at cost; "0.00" when none; null when a written-off line cannot be valued. */
  writeOff: string | null;
  tripShare: string | null;
  /** The complete figure: only when status is COMPLETE. */
  contribution: string | null;
  partial: PartialContribution | null;
  note: string | null;
  lines: number;
  costedLines: number;
  missingCostLines: number;
  missingPriceLines: number;
  /** Rejected lines whose disposition staff have not recorded. */
  dispositionNotRecorded: number;
  rejectedValue: string;
  /** Lines whose cost is the one frozen on the order line, because no dated product cost in the line's unit applies. */
  orderCostLines: number;
  oldestCostDate: string | null;
  newestCostDate: string | null;
  lossMaking: boolean;
  /** Milestone 33: lines with no price or no cost, one entry per line. */
  fixes: LineFix[];
};

export type TripContribution = {
  tripId: string;
  reference: string;
  tripStatus: string;
  date: string;
  /** Provisional until the trip is settled; null when no trip cost is recorded. */
  basis: "PROVISIONAL" | "SETTLED" | null;
  status: ContributionStatus;
  /** Selling price of the priced lines of the USD orders. */
  tsp: string;
  tspComplete: boolean;
  /** M91: selling price of the lines whose purchase cost is known: what the coverage is worked out from. */
  tspCosted: string;
  /** Purchase price of the costed lines. */
  tppCosted: string;
  tppComplete: boolean;
  writeOff: string;
  tripCost: string | null;
  costBreakdown: CostBreakdownLine[];
  contribution: string | null;
  partial: PartialContribution | null;
  note: string | null;
  orders: number;
  drops: number;
  completeOrders: number;
  partialOrders: number;
  notComputedOrders: number;
  lines: number;
  costedLines: number;
  missingCostLines: number;
  missingPriceLines: number;
  dispositionNotRecorded: number;
  rejectedValue: string;
  excludedOrders: number;
  otherCostCurrencies: string[];
  excludedCostLinesUsd: string | null;
  /** Lines costed from the order line's own cost (see OrderContribution.orderCostLines). */
  orderCostLines: number;
  /** Settled trips only: cash the settlement does not account for (USD, signed), else null. */
  unaccountedUsd: string | null;
  oldestCostDate: string | null;
  newestCostDate: string | null;
  allocationMethod: CostAllocationMethodValue;
  allocationExplanation: string | null;
  /** Milestone 33: settled, but no spend itemised; the trip cost is the cash given less returns (provisional). */
  settledWithoutSpend: boolean;
  /** M72: the trip cost is the truck hire alone. */
  hireOnly: boolean;
  /** Milestone 33: every line on the trip's USD orders that has no price or no cost. */
  fixes: LineFix[];
};

/**
 * M93 -- one order line with its share of everything, so that products can be judged by the same contribution as trips,
 * customers and orders. The trip cost of an order is shared over its lines by selling value. Not rounded: the lines of an
 * order add up to the order. `known` is false when a price, a purchase cost or the trip cost is missing; then
 * `contribution` is null, never a guess.
 */
export type LineContribution = {
  tripId: string; orderId: string; reference: string; customerId: string; customerName: string;
  productId: string | null; productName: string; unit: string; quantity: string;
  sales: string | null; purchase: string | null; writeOff: string | null; tripShare: string | null; contribution: string | null;
  known: boolean;
};

export type ContributionResult = { trips: TripContribution[]; orders: OrderContribution[]; lines: LineContribution[] };

type LineCalc = {
  sales: Prisma.Decimal | null;
  cost: Prisma.Decimal | null;
  writeOff: Prisma.Decimal | null;
  costDate: string | null;
  rejectedValue: Prisma.Decimal;
  needsDisposition: boolean;
};

function calcLine(l: ContribLineInput): LineCalc {
  const qty = D(l.quantity);
  const sales = l.unitPrice === null ? null : qty.times(D(l.unitPrice));
  const writtenOff = l.disposition.recorded ? D(l.disposition.writtenOffQuantity) : ZERO;
  const rejected = D(l.rejectedQuantity);
  let cost: Prisma.Decimal | null = null;
  let writeOff: Prisma.Decimal | null = ZERO;
  let costDate: string | null = null;
  if (l.unitCost.status === "COSTED") {
    const unit = D(l.unitCost.unitCost);
    cost = unit.times(qty);
    writeOff = unit.times(writtenOff);
    costDate = l.unitCost.costDate;
  } else if (writtenOff.greaterThan(0)) {
    writeOff = null;
  }
  return {
    sales,
    cost,
    writeOff,
    costDate,
    rejectedValue: l.unitPrice === null ? ZERO : rejected.times(D(l.unitPrice)),
    needsDisposition: rejected.greaterThan(0) && !l.disposition.recorded,
  };
}

function fixed(v: Prisma.Decimal | null): string | null {
  return v === null ? null : v.toFixed(2);
}

function minDate(dates: (string | null)[]): string | null {
  const real = dates.filter((d): d is string => d !== null).sort();
  return real[0] ?? null;
}
function maxDate(dates: (string | null)[]): string | null {
  const real = dates.filter((d): d is string => d !== null).sort();
  return real[real.length - 1] ?? null;
}

/** Whole days from `costDate` to `onDate` (both YYYY-MM-DD); never negative. */
export function costAgeDays(costDate: string, onDate: string): number {
  const a = new Date(`${costDate.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${onDate.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function lineNote(l: ContribLineInput): string | null {
  if (l.unitCost.status === "COST_NOT_LOADED") return `Cost not loaded for ${l.productName}`;
  if (l.unitCost.status === "UNIT_MISMATCH") return `Cost is per ${l.unitCost.costUnit}, sold per ${l.unitCost.lineUnit} (${l.productName})`;
  return null;
}

export function computeContribution(trips: readonly ContribTripInput[]): ContributionResult {
  const outTrips: TripContribution[] = [];
  const outOrders: OrderContribution[] = [];
  const outLines: LineContribution[] = [];

  for (const trip of trips) {
    const usdOrders = trip.orders.filter((o) => o.currency === CONTRIBUTION_CURRENCY);
    const excluded = trip.orders.length - usdOrders.length;
    const calcs = usdOrders.map((o) => ({ order: o, lines: o.lines.map((l) => ({ input: l, calc: calcLine(l) })) }));

    // Order sales (null when any line is unpriced) drive the trip-cost allocation, exactly as the trip page does.
    const orderSales = calcs.map((c) => (c.lines.some((l) => l.calc.sales === null) ? null : c.lines.reduce((s, l) => s.plus(l.calc.sales!), ZERO)));

    let shares = new Map<string, Prisma.Decimal>();
    let allocationExplanation: string | null = null;
    let allocationFailure: string | null = null;
    const tripCost = trip.tripCost && D(trip.tripCost.total).greaterThan(0) ? D(trip.tripCost.total) : null;
    if (tripCost && usdOrders.length > 0) {
      const alloc: AllocationOrder[] = calcs.map((c, i) => {
        const units = new Set(c.order.lines.map((l) => l.unit));
        const qty = c.order.lines.reduce((s, l) => s.plus(D(l.quantity)), ZERO);
        return { orderId: c.order.orderId, stopKey: c.order.stopKey, salesValue: orderSales[i] === null ? null : orderSales[i]!.toFixed(2), salesCurrency: CONTRIBUTION_CURRENCY, quantity: qty.toFixed(4), unit: units.size === 1 ? [...units][0] : null };
      });
      const result = allocateTripCost(tripCost.toFixed(4), trip.allocationMethod, alloc);
      if (result.ok) {
        shares = new Map(result.shares.map((s) => [s.orderId, D(s.amount)]));
        allocationExplanation = result.explanation;
      } else {
        allocationFailure = result.reason;
      }
    }

    // Exact (unrounded) figures per order. The trip figure is the sum of these, rounded ONCE, so it can never drift a cent
    // away from TSP - TPP - write-offs - trip cost the way a sum of already-rounded order figures can.
    const exactComplete = new Map<string, Prisma.Decimal>();
    const exactPartial = new Map<string, Prisma.Decimal>();

    const tripOrders: OrderContribution[] = calcs.map((c, i) => {
      const share = shares.get(c.order.orderId) ?? null;
      const lineCount = c.lines.length;
      const missingPrice = c.lines.filter((l) => l.calc.sales === null).length;
      const missingCost = c.lines.filter((l) => l.calc.cost === null).length;
      const unvaluedWriteOff = c.lines.some((l) => l.calc.writeOff === null);
      const costDates = c.lines.map((l) => l.calc.costDate);
      const notes: string[] = [];
      for (const l of c.lines) {
        const n = lineNote(l.input);
        if (n) notes.push(n);
        else if (l.calc.writeOff === null) notes.push(`Written-off quantity of ${l.input.productName} cannot be valued without a cost`);
      }
      if (missingPrice > 0) notes.push(`${missingPrice} line(s) have no approved price`);

      const base = {
        tripId: trip.tripId,
        orderId: c.order.orderId,
        reference: c.order.reference,
        customerId: c.order.customerId,
        customerName: c.order.customerName,
        stopKey: c.order.stopKey,
        lines: lineCount,
        costedLines: lineCount - missingCost,
        missingCostLines: missingCost,
        missingPriceLines: missingPrice,
        dispositionNotRecorded: c.lines.filter((l) => l.calc.needsDisposition).length,
        rejectedValue: c.lines.reduce((s, l) => s.plus(l.calc.rejectedValue), ZERO).toFixed(2),
        orderCostLines: c.lines.filter((l) => l.input.unitCost.status === "COSTED" && l.input.unitCost.source === "ORDER_LINE").length,
        oldestCostDate: minDate(costDates),
        newestCostDate: maxDate(costDates),
        fixes: c.lines
          .filter((l) => l.calc.sales === null || l.calc.cost === null)
          .map((l) => ({
            orderId: c.order.orderId,
            reference: c.order.reference,
            customerName: c.order.customerName,
            orderLineId: l.input.orderLineId ?? null,
            productId: l.input.productId,
            productName: l.input.productName,
            unit: l.input.unit,
            missingPrice: l.calc.sales === null,
            missingCost: l.calc.cost === null,
            costReason: l.calc.cost === null ? costReason(l.input) : null,
          })),
      };

      const tsp = orderSales[i];
      const tpp = missingCost === 0 ? c.lines.reduce((s, l) => s.plus(l.calc.cost!), ZERO) : null;
      const writeOff = unvaluedWriteOff ? null : c.lines.reduce((s, l) => s.plus(l.calc.writeOff!), ZERO);

      if (share === null) {
        const reason = trip.tripCost === null || tripCost === null ? "No USD trip cost recorded" : allocationFailure ?? "Trip cost could not be allocated";
        return { ...base, status: "NOT_COMPUTED", tsp: fixed(tsp), tpp: fixed(tpp), writeOff: fixed(writeOff), tripShare: null, contribution: null, partial: null, note: [reason, ...notes].join("; "), lossMaking: false };
      }

      if (tsp !== null && tpp !== null && writeOff !== null) {
        const contribution = tsp.minus(tpp).minus(writeOff).minus(share);
        exactComplete.set(c.order.orderId, contribution);
        return { ...base, status: "COMPLETE", tsp: fixed(tsp), tpp: fixed(tpp), writeOff: fixed(writeOff), tripShare: fixed(share), contribution: fixed(contribution), partial: null, note: null, lossMaking: contribution.isNegative() };
      }

      // Partial: only the lines that are priced AND costed (and whose write-off can be valued), each carrying
      // its share of the order's trip cost by selling value (equal split when the order has no value).
      const qualifying = c.lines.filter((l) => l.calc.sales !== null && l.calc.cost !== null && l.calc.writeOff !== null);
      if (qualifying.length === 0) {
        return { ...base, status: "NOT_COMPUTED", tsp: fixed(tsp), tpp: fixed(tpp), writeOff: fixed(writeOff), tripShare: fixed(share), contribution: null, partial: null, note: notes.join("; ") || "No line is both priced and costed", lossMaking: false };
      }
      const pricedSales = c.lines.reduce((s, l) => (l.calc.sales === null ? s : s.plus(l.calc.sales)), ZERO);
      const qualifyingSales = qualifying.reduce((s, l) => s.plus(l.calc.sales!), ZERO);
      const fraction = pricedSales.isZero() ? D(qualifying.length).dividedBy(lineCount) : qualifyingSales.dividedBy(pricedSales);
      const amount = qualifying.reduce((s, l) => s.plus(l.calc.sales!).minus(l.calc.cost!).minus(l.calc.writeOff!), ZERO).minus(share.times(fraction));
      exactPartial.set(c.order.orderId, amount);
      return {
        ...base,
        status: "PARTIAL",
        tsp: fixed(tsp),
        tpp: fixed(tpp),
        writeOff: fixed(writeOff),
        tripShare: fixed(share),
        contribution: null,
        partial: { amount: amount.toFixed(2), costedLines: qualifying.length, totalLines: lineCount, missingCostLines: lineCount - qualifying.length },
        note: notes.join("; ") || null,
        lossMaking: false,
      };
    });
    outOrders.push(...tripOrders);
    for (const c of calcs) {
      const share = shares.get(c.order.orderId) ?? null;
      const priced = c.lines.reduce((s, l) => s.plus(l.calc.sales ?? 0), ZERO);
      for (const { input, calc } of c.lines) {
        const tripShare = share === null || calc.sales === null ? null : priced.isZero() ? share.dividedBy(c.lines.length) : share.times(calc.sales).dividedBy(priced);
        const known = tripShare !== null && calc.sales !== null && calc.cost !== null && calc.writeOff !== null;
        outLines.push({
          tripId: trip.tripId, orderId: c.order.orderId, reference: c.order.reference, customerId: c.order.customerId, customerName: c.order.customerName,
          productId: input.productId, productName: input.productName, unit: input.unit, quantity: input.quantity,
          sales: calc.sales?.toString() ?? null, purchase: calc.cost?.toString() ?? null, writeOff: calc.writeOff?.toString() ?? null, tripShare: tripShare?.toString() ?? null,
          contribution: known ? calc.sales!.minus(calc.cost!).minus(calc.writeOff!).minus(tripShare!).toString() : null, known,
        });
      }
    }

    // ---- trip roll-up
    const complete = tripOrders.filter((o) => o.status === "COMPLETE");
    const partial = tripOrders.filter((o) => o.status === "PARTIAL");
    const notComputed = tripOrders.filter((o) => o.status === "NOT_COMPUTED");
    const lines = tripOrders.reduce((s, o) => s + o.lines, 0);
    const costedLines = tripOrders.reduce((s, o) => s + o.costedLines, 0);
    const sum = (f: (o: OrderContribution) => string | null) => tripOrders.reduce((s, o) => s.plus(f(o) ?? 0), ZERO);

    // TSP/TPP/write-off over lines (not orders) so a partly priced or costed order still contributes what it knows.
    let tspAll = ZERO;
    let tspCosted = ZERO;
    let tppCosted = ZERO;
    let writeOffAll = ZERO;
    for (const c of calcs) {
      for (const l of c.lines) {
        if (l.calc.sales !== null) tspAll = tspAll.plus(l.calc.sales);
        if (l.calc.sales !== null && l.calc.cost !== null) tspCosted = tspCosted.plus(l.calc.sales);
        if (l.calc.cost !== null) tppCosted = tppCosted.plus(l.calc.cost);
        if (l.calc.writeOff !== null) writeOffAll = writeOffAll.plus(l.calc.writeOff);
      }
    }

    let status: ContributionStatus;
    let contribution: string | null = null;
    let partialOut: PartialContribution | null = null;
    let note: string | null = null;
    if (usdOrders.length === 0) {
      status = "NOT_COMPUTED";
      note = trip.orders.length === 0 ? "The trip carries no orders" : "No USD order on this trip";
    } else if (tripCost === null) {
      status = "NOT_COMPUTED";
      note = "No USD trip cost recorded: contribution is not computed, never shown as if the trip cost nothing";
    } else if (notComputed.length === 0 && partial.length === 0) {
      status = "COMPLETE";
      contribution = [...exactComplete.values()].reduce((s, v) => s.plus(v), ZERO).toFixed(2);
    } else if (complete.length + partial.length > 0 && allocationFailure === null) {
      status = "PARTIAL";
      const amount = [...exactComplete.values(), ...exactPartial.values()].reduce((s, v) => s.plus(v), ZERO);
      const qualifying = complete.reduce((s, o) => s + o.lines, 0) + partial.reduce((s, o) => s + o.partial!.costedLines, 0);
      partialOut = { amount: amount.toFixed(2), costedLines: qualifying, totalLines: lines, missingCostLines: lines - qualifying };
    } else {
      status = "NOT_COMPUTED";
      note = allocationFailure ?? notComputed[0]?.note ?? "Not computed";
    }

    outTrips.push({
      tripId: trip.tripId,
      reference: trip.reference,
      tripStatus: trip.status,
      date: trip.date,
      basis: trip.tripCost === null ? null : trip.tripCost.basis === "ACTUAL" ? "SETTLED" : "PROVISIONAL",
      status,
      tsp: tspAll.toFixed(2),
      tspComplete: tripOrders.every((o) => o.missingPriceLines === 0),
      tspCosted: tspCosted.toFixed(2),
      tppCosted: tppCosted.toFixed(2),
      tppComplete: tripOrders.every((o) => o.missingCostLines === 0),
      writeOff: writeOffAll.toFixed(2),
      tripCost: tripCost ? tripCost.toFixed(2) : null,
      costBreakdown: tripCost ? (trip.tripCost?.breakdown ?? []) : [],
      contribution,
      partial: partialOut,
      note,
      orders: usdOrders.length,
      drops: new Set(usdOrders.map((o) => o.stopKey)).size,
      completeOrders: complete.length,
      partialOrders: partial.length,
      notComputedOrders: notComputed.length,
      lines,
      costedLines,
      missingCostLines: lines - costedLines,
      missingPriceLines: tripOrders.reduce((s, o) => s + o.missingPriceLines, 0),
      dispositionNotRecorded: tripOrders.reduce((s, o) => s + o.dispositionNotRecorded, 0),
      rejectedValue: sum((o) => o.rejectedValue).toFixed(2),
      excludedOrders: excluded,
      otherCostCurrencies: trip.otherCostCurrencies,
      excludedCostLinesUsd: trip.excludedCostLinesUsd,
      orderCostLines: tripOrders.reduce((s, o) => s + o.orderCostLines, 0),
      unaccountedUsd: trip.tripCost?.basis === "ACTUAL" && trip.settlementUnaccountedUsd && !D(trip.settlementUnaccountedUsd).isZero() ? D(trip.settlementUnaccountedUsd).toFixed(2) : null,
      oldestCostDate: minDate(tripOrders.map((o) => o.oldestCostDate)),
      newestCostDate: maxDate(tripOrders.map((o) => o.newestCostDate)),
      allocationMethod: trip.allocationMethod,
      allocationExplanation,
      settledWithoutSpend: trip.tripCost?.settledWithoutSpend === true,
      hireOnly: trip.tripCost?.hireOnly === true,
      fixes: tripOrders.flatMap((o) => o.fixes),
    });
  }
  return { trips: outTrips, orders: outOrders, lines: outLines };
}

/** Label for a figure's basis, shown beside every contribution. */
export function basisLabel(basis: TripContribution["basis"]): string {
  if (basis === "SETTLED") return "Settled (actual spend)";
  if (basis === "PROVISIONAL") return "Provisional (cash advance, not yet settled)";
  return "No trip cost recorded";
}

/** Totals over many trips, for the Director card. Only COMPLETE trips make the complete total; PARTIAL ones are summed apart and named. */
export function summariseContribution(trips: readonly TripContribution[]) {
  let complete = ZERO;
  let partialAmount = ZERO;
  let completeTrips = 0;
  let partialTrips = 0;
  let notComputedTrips = 0;
  let provisional = 0;
  let settled = 0;
  let missingCostLines = 0;
  let dispositionNotRecorded = 0;
  let unaccountedTrips = 0;
  let writeOff = ZERO;
  for (const t of trips) {
    if (t.status === "COMPLETE") {
      complete = complete.plus(t.contribution!);
      completeTrips += 1;
    } else if (t.status === "PARTIAL") {
      partialAmount = partialAmount.plus(t.partial!.amount);
      partialTrips += 1;
    } else notComputedTrips += 1;
    if (t.basis === "SETTLED") settled += 1;
    else if (t.basis === "PROVISIONAL") provisional += 1;
    missingCostLines += t.missingCostLines;
    dispositionNotRecorded += t.dispositionNotRecorded;
    if (t.unaccountedUsd !== null) unaccountedTrips += 1;
    writeOff = writeOff.plus(t.writeOff);
  }
  return {
    trips: trips.length,
    completeTrips,
    partialTrips,
    notComputedTrips,
    completeAmount: complete.toFixed(2),
    partialAmount: partialAmount.toFixed(2),
    provisionalTrips: provisional,
    settledTrips: settled,
    missingCostLines,
    dispositionNotRecorded,
    unaccountedTrips,
    writeOff: writeOff.toFixed(2),
  };
}

/**
 * M91 -- from sales to contribution over many trips. Only complete trips are in the steps, so the steps always add up to
 * the result; partial and uncosted trips are counted beside it. Coverage is over every trip: the share of the sales
 * value whose purchase cost is known, null when nothing was sold.
 */
export function contributionSteps(trips: readonly TripContribution[]) {
  const done = trips.filter((t) => t.status === "COMPLETE");
  const total = (rows: readonly TripContribution[], of: (t: TripContribution) => string | null) => rows.reduce((sum, t) => sum.plus(of(t) ?? 0), ZERO);
  const sold = total(trips, (t) => t.tsp);
  return {
    ...summariseContribution(trips),
    sales: total(done, (t) => t.tsp).toFixed(2),
    purchase: total(done, (t) => t.tppCosted).toFixed(2),
    writeOff: total(done, (t) => t.writeOff).toFixed(2),
    tripCost: total(done, (t) => t.tripCost).toFixed(2),
    contribution: total(done, (t) => t.contribution).toFixed(2),
    losing: done.filter((t) => D(t.contribution!).isNegative()).length,
    coveragePercent: sold.isZero() ? null : Number(total(trips, (t) => t.tspCosted).dividedBy(sold).times(100).toFixed(1)),
  };
}
