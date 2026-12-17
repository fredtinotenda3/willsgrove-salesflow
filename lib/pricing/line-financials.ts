/**
 * Milestone 31 -- order-line financials (pure, no floats, safe in the browser).
 *
 *   Selling total       = quantity x Unit Price   (Unit Price from the Selling Price tab)
 *   Buying total        = quantity x Unit Cost    (Unit Cost from the Buying Cost tab)
 *   Gross contribution  = selling total - buying total
 *   Gross contribution% = gross contribution / selling total x 100   (none when the selling total is 0)
 *
 * This is gross contribution on goods only. Trip cash (fuel, tolls,
 * allowances) and other operating costs are not in it; they are taken off
 * in the trip/invoice contribution (lib/contribution/core.ts).
 *
 * Money is scaled bigint at 4 decimal places, the house convention.
 * Rounding: each line total is rounded once, half-up, to 4 decimals --
 * exactly as lib/order-pricing.ts rounds the line subtotal the order pages
 * show -- and order totals are the plain sum of those line totals, so what
 * the order form previews and what the order pages show always agree. The
 * contribution itself is a difference of two already-rounded totals (no
 * further rounding), and the percentage is computed from those exact
 * figures and rounded once, half away from zero, to PERCENT_DECIMALS.
 */
import { parseMoneyDecimal } from "@/lib/order-pricing";

const SCALE = BigInt(10_000);
export const PERCENT_DECIMALS = 6;

/** Signed 4-decimal text ("-12.5000"), unlike formatMoneyDecimal which is for non-negative amounts. */
export function formatSigned4(v: bigint): string {
  const neg = v < BigInt(0);
  const a = neg ? -v : v;
  return `${neg ? "-" : ""}${a / SCALE}.${(a % SCALE).toString().padStart(4, "0")}`;
}

/** q (4dp) x u (4dp) = 8dp, rounded half-up to 4dp. Both inputs are non-negative. */
function lineTotal(q: bigint, u: bigint): bigint {
  return (q * u + SCALE / BigInt(2)) / SCALE;
}

/** numerator/denominator x 100 at PERCENT_DECIMALS, rounded half away from zero. */
function percent(numerator: bigint, denominator: bigint): string | null {
  if (denominator === BigInt(0)) return null;
  const scale = BigInt(10) ** BigInt(PERCENT_DECIMALS);
  const neg = numerator < BigInt(0) !== denominator < BigInt(0);
  const n = numerator < BigInt(0) ? -numerator : numerator;
  const d = denominator < BigInt(0) ? -denominator : denominator;
  const v = (n * BigInt(100) * scale * BigInt(2) + d) / (d * BigInt(2));
  return `${neg && v !== BigInt(0) ? "-" : ""}${v / scale}.${(v % scale).toString().padStart(PERCENT_DECIMALS, "0")}`;
}

export type LineFinancials = {
  /** quantity x unit price, or null when either is missing or not a valid non-negative decimal (max 4 dp). */
  sellingTotal: string | null;
  /** quantity x unit cost, or null likewise. */
  buyingTotal: string | null;
  /** Only when both totals exist: a missing price or cost is never treated as zero. */
  grossContribution: string | null;
  /** Only when both totals exist and the selling total is not zero. */
  grossContributionPercent: string | null;
};

const parse = (v: string | null | undefined): bigint | null => (v === null || v === undefined ? null : parseMoneyDecimal(v.trim()));

export function lineFinancials(quantity: string | null | undefined, unitPrice: string | null | undefined, unitCost: string | null | undefined): LineFinancials {
  const q = parse(quantity);
  const p = parse(unitPrice);
  const c = parse(unitCost);
  const selling = q !== null && p !== null ? lineTotal(q, p) : null;
  const buying = q !== null && c !== null ? lineTotal(q, c) : null;
  const gc = selling !== null && buying !== null ? selling - buying : null;
  return {
    sellingTotal: selling === null ? null : formatSigned4(selling),
    buyingTotal: buying === null ? null : formatSigned4(buying),
    grossContribution: gc === null ? null : formatSigned4(gc),
    grossContributionPercent: gc === null || selling === null ? null : percent(gc, selling),
  };
}

export type OrderFinancials = {
  lines: LineFinancials[];
  /** Sum of the line selling totals that exist. */
  sellingTotal: string;
  /** Sum of the line buying totals that exist. */
  buyingTotal: string;
  /** Over lines that have BOTH a price and a cost; partial when `complete` is false. */
  grossContribution: string | null;
  grossContributionPercent: string | null;
  /** Selling total of the lines included in the contribution (the base of the percentage). */
  contributionSellingBase: string;
  linesWithoutPrice: number;
  linesWithoutCost: number;
  /** Every line has both a price and a cost. */
  complete: boolean;
};

export function orderFinancials(lines: readonly { quantity: string | null | undefined; unitPrice: string | null | undefined; unitCost: string | null | undefined }[]): OrderFinancials {
  const computed = lines.map((l) => lineFinancials(l.quantity, l.unitPrice, l.unitCost));
  let selling = BigInt(0);
  let buying = BigInt(0);
  let base = BigInt(0);
  let gc = BigInt(0);
  let both = 0;
  for (const l of computed) {
    const s = l.sellingTotal === null ? null : parseSigned(l.sellingTotal);
    const b = l.buyingTotal === null ? null : parseSigned(l.buyingTotal);
    if (s !== null) selling += s;
    if (b !== null) buying += b;
    if (s !== null && b !== null) {
      both += 1;
      base += s;
      gc += s - b;
    }
  }
  return {
    lines: computed,
    sellingTotal: formatSigned4(selling),
    buyingTotal: formatSigned4(buying),
    grossContribution: both > 0 ? formatSigned4(gc) : null,
    grossContributionPercent: both > 0 ? percent(gc, base) : null,
    contributionSellingBase: formatSigned4(base),
    linesWithoutPrice: computed.filter((l) => l.sellingTotal === null).length,
    linesWithoutCost: computed.filter((l) => l.buyingTotal === null).length,
    complete: computed.length > 0 && both === computed.length,
  };
}

function parseSigned(text: string): bigint {
  const neg = text.startsWith("-");
  const v = parseMoneyDecimal(neg ? text.slice(1) : text);
  if (v === null) throw new Error(`Not a 4-decimal amount: ${text}`);
  return neg ? -v : v;
}
