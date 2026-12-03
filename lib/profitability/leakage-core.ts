import { Prisma } from "@prisma/client";

/**
 * Milestone 17C/D -- lost-sales value split (pure). Confirmed lost and
 * awaiting the customer's decision are DIFFERENT facts and are never added
 * together: a pending decision may still become a substitution or a back
 * order. Value = quantity x (stored estimate price, else the order line's
 * approved price, else its customer price); unpriced rows are counted, never
 * valued at zero.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const AWAITING = new Set(["PENDING_DECISION", "AWAITING_SUPPLY"]);

export type DemandRow = {
  status: string;
  confirmedLostQuantity: Prisma.Decimal.Value;
  outstandingQuantity: Prisma.Decimal.Value;
  estimatedUnitPrice: Prisma.Decimal.Value | null;
  lineApprovedUnitPrice: Prisma.Decimal.Value | null;
  lineCustomerUnitPrice: Prisma.Decimal.Value | null;
};

export type LostSplit = {
  failures: number;
  confirmed: { count: number; value: string; unpriced: number };
  awaiting: { count: number; value: string; unpriced: number };
};

export function splitLostSales(rows: readonly DemandRow[]): LostSplit {
  let cCount = 0;
  let cUnpriced = 0;
  let cValue = D(0);
  let aCount = 0;
  let aUnpriced = 0;
  let aValue = D(0);
  let failures = 0;
  for (const r of rows) {
    if (r.status === "SUPERSEDED") continue;
    failures += 1;
    const price = r.estimatedUnitPrice ?? r.lineApprovedUnitPrice ?? r.lineCustomerUnitPrice;
    const lost = D(r.confirmedLostQuantity);
    if (lost.greaterThan(0)) {
      cCount += 1;
      if (price === null) cUnpriced += 1;
      else cValue = cValue.plus(lost.times(D(price)));
    }
    const open = D(r.outstandingQuantity);
    if (AWAITING.has(r.status) && open.greaterThan(0)) {
      aCount += 1;
      if (price === null) aUnpriced += 1;
      else aValue = aValue.plus(open.times(D(price)));
    }
  }
  return { failures, confirmed: { count: cCount, value: cValue.toFixed(2), unpriced: cUnpriced }, awaiting: { count: aCount, value: aValue.toFixed(2), unpriced: aUnpriced } };
}
