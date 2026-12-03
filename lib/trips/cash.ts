import { Prisma } from "@prisma/client";
import type { AdvanceState, TripPaymentMethodValue } from "@/lib/trips/constants";

/**
 * Milestone 17A -- trip cash arithmetic (pure).
 *
 * Every figure is per currency. Nothing here ever adds two currencies
 * together; callers receive one row per currency code.
 */

const D = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const ZERO = D(0);

export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

/** Upper-cases and validates an ISO-4217-shaped code ("usd" -> "USD"). Null when it is not three letters. */
export function normaliseCurrency(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return CURRENCY_CODE_PATTERN.test(code) ? code : null;
}

/**
 * Whether an advance line is real cash handed out.
 *   VOIDED            voided (the cash never left, or went back before departure)
 *   PENDING_APPROVAL  waiting on its approval request -- not issued yet
 *   NOT_ISSUED        its approval request was rejected, withdrawn or cancelled
 *   ISSUED            no approval needed, or approved
 */
export function deriveAdvanceState(line: { voidedAt: Date | string | null; approvalRequestId: string | null }, approvalStatus: string | null): AdvanceState {
  if (line.voidedAt) return "VOIDED";
  if (!line.approvalRequestId) return "ISSUED";
  if (approvalStatus === "APPROVED") return "ISSUED";
  if (approvalStatus === "PENDING" || approvalStatus === "DRAFT" || approvalStatus === null) return "PENDING_APPROVAL";
  return "NOT_ISSUED";
}

export type CashPositionInput = {
  advances: { currency: string; amount: Prisma.Decimal.Value; state: AdvanceState }[];
  spend: { currency: string; amount: Prisma.Decimal.Value; paymentMethod: TripPaymentMethodValue }[];
  returns: { currency: string; amount: Prisma.Decimal.Value }[];
};

export type CashOutcome = "BALANCED" | "SHORTFALL" | "OVERAGE";

export type CashPositionRow = {
  currency: string;
  /** Issued advance (ISSUED lines only). */
  advanceIssued: string;
  /** Advance still awaiting approval -- shown, never counted as cash out. */
  advancePending: string;
  cashSpent: string;
  /** Fuel drawn on the company fuel account (payment method FUEL_CARD): a real ACTUAL cost, never drawn from the advance. Field name kept for compatibility. */
  fuelCardSpent: string;
  cashReturned: string;
  /**
   * advanceIssued - cashSpent - cashReturned.
   *   > 0  SHORTFALL: cash handed out and not accounted for (owed by the crew)
   *   < 0  OVERAGE:   the crew spent their own money (owed to the crew)
   */
  unaccounted: string;
  outcome: CashOutcome;
};

/** Per-currency cash reconciliation of one trip. Rows sorted by currency code. */
export function computeCashPosition(input: CashPositionInput): CashPositionRow[] {
  type Acc = { issued: Prisma.Decimal; pending: Prisma.Decimal; cash: Prisma.Decimal; card: Prisma.Decimal; returned: Prisma.Decimal };
  const byCurrency = new Map<string, Acc>();
  const acc = (currency: string): Acc => {
    let row = byCurrency.get(currency);
    if (!row) {
      row = { issued: ZERO, pending: ZERO, cash: ZERO, card: ZERO, returned: ZERO };
      byCurrency.set(currency, row);
    }
    return row;
  };
  for (const a of input.advances) {
    if (a.state === "ISSUED") acc(a.currency).issued = acc(a.currency).issued.plus(D(a.amount));
    else if (a.state === "PENDING_APPROVAL") acc(a.currency).pending = acc(a.currency).pending.plus(D(a.amount));
  }
  for (const s of input.spend) {
    const row = acc(s.currency);
    if (s.paymentMethod === "FUEL_CARD") row.card = row.card.plus(D(s.amount));
    else row.cash = row.cash.plus(D(s.amount));
  }
  for (const r of input.returns) acc(r.currency).returned = acc(r.currency).returned.plus(D(r.amount));

  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, row]) => {
      const unaccounted = row.issued.minus(row.cash).minus(row.returned);
      return {
        currency,
        advanceIssued: row.issued.toFixed(2),
        advancePending: row.pending.toFixed(2),
        cashSpent: row.cash.toFixed(2),
        fuelCardSpent: row.card.toFixed(2),
        cashReturned: row.returned.toFixed(2),
        unaccounted: unaccounted.toFixed(2),
        outcome: unaccounted.isZero() ? "BALANCED" : unaccounted.greaterThan(0) ? "SHORTFALL" : "OVERAGE",
      };
    });
}

/** Sum of amounts per currency (never across currencies). */
export function sumByCurrency(rows: { currency: string; amount: Prisma.Decimal.Value }[]): Map<string, Prisma.Decimal> {
  const out = new Map<string, Prisma.Decimal>();
  for (const r of rows) out.set(r.currency, (out.get(r.currency) ?? ZERO).plus(D(r.amount)));
  return out;
}

/**
 * Fuel line consistency: when litres AND price per litre are both given they
 * must explain the amount to within one cent. Returns null when consistent
 * (or not checkable), else a message.
 */
export function checkFuelLine(line: { amount: string; litres?: string | null; pricePerLitre?: string | null }): string | null {
  if (!line.litres || !line.pricePerLitre) return null;
  const expected = D(line.litres).times(D(line.pricePerLitre));
  if (expected.minus(D(line.amount)).abs().greaterThan(D("0.01"))) {
    return `Fuel amount ${D(line.amount).toFixed(2)} does not match ${line.litres} L × ${line.pricePerLitre} = ${expected.toFixed(2)}.`;
  }
  return null;
}

/**
 * Which approval policy, if any, an advance submission trips.
 *
 * The test is cumulative per currency (everything already issued or pending on
 * the trip in that currency plus this submission), so an advance cannot be
 * split into several small ones to stay under the line. Among active policies
 * for that currency, the one with the LOWEST threshold that is exceeded wins.
 */
export function selectAdvanceApprovalPolicy<P extends { id: string; currency: string | null; thresholdAmount: Prisma.Decimal.Value | null }>(
  policies: readonly P[],
  currency: string,
  tripTotalAfter: Prisma.Decimal.Value
): P | null {
  const total = D(tripTotalAfter);
  const candidates = policies
    .filter((p) => p.currency === currency && p.thresholdAmount !== null && total.greaterThan(D(p.thresholdAmount)))
    .sort((a, b) => D(a.thresholdAmount as Prisma.Decimal.Value).comparedTo(D(b.thresholdAmount as Prisma.Decimal.Value)) || a.id.localeCompare(b.id));
  return candidates[0] ?? null;
}
