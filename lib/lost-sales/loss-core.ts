import { Prisma } from "@prisma/client";
import { OPEN_CLAIM_STATUSES } from "@/lib/metrics/definitions";
import { productsForShare, REPEAT_ORDERS, type ShortageReport } from "./shortage-report";

/**
 * Milestone 95 -- claims and returned goods, beside the lost sales of shortage-report.ts. Pure.
 *
 * Three different things, never added together:
 *   lost sales   ordered but never supplied: an estimate at order prices
 *   claims       supplied and invoiced, and the customer disagrees: in dispute until settled; only a SAP credit note is money given back
 *   returned     rejected at delivery: resold or back in stock is no loss, thrown away is one, at purchase cost
 * One delivery can show up in two of them (rejected goods also make a claim), which is why there is no grand total.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
type Dec = Prisma.Decimal;
const ZERO = D(0);
const money = (v: Dec) => Number(v.toFixed(2));
const sum = <T,>(rows: readonly T[], of: (r: T) => Prisma.Decimal.Value) => rows.reduce<Dec>((s, r) => s.plus(of(r)), ZERO);
const isOpen = (status: string) => (OPEN_CLAIM_STATUSES as readonly string[]).includes(status);

// ---------------------------------------------------------------- claims

export type ClaimFact = {
  id: string; reference: string; customerId: string; customer: string; /** When the customer raised it. */ day: string; status: string;
  /** Against which invoice or order. */ document: string;
  lines: { productKey: string; product: string; reason: string; /** At the invoiced price; null when there is no price. */ claimed: string | null }[];
  /** What a manager approved, and what SAP credit notes really gave back. */
  approved: string; credited: string; resolvedDay: string | null;
};
export const CLAIM_AGES = [{ key: "0", name: "Up to 7 days", to: 8 }, { key: "8", name: "8 to 30 days", to: 31 }, { key: "31", name: "Over 30 days", to: Infinity }] as const;
export type ClaimRow = { id: string; reference: string; customerId: string; customer: string; day: string; status: string; document: string; reasons: string[]; products: string[]; claimed: number; unpriced: number; approved: number; credited: number; /** Approved but not yet credited by SAP. */ owed: number; open: boolean; age: number; days: number | null };
export type Ranked = { key: string; label: string; value: number; count: number };
export type ClaimsReport = {
  /** Claims raised in the period. claimed - rejected - settledWithout - open = credited, always. */
  raised: { claims: number; claimed: number; rejected: number; settledWithout: number; open: number; credited: number; unpriced: number; /** Mean days from claim to settlement, over `settled` claims. */ days: number | null; settled: number };
  /** Whatever the period: every claim still open today. */
  now: { claims: number; claimed: number; oldest: number | null; ages: { key: string; name: string; claims: number; claimed: number }[]; /** Over all claims, open or not. */ owed: number; owedClaims: number };
  rows: ClaimRow[]; /** Ids raised in the period. */ raisedIds: string[];
  reasons: Ranked[]; products: Ranked[]; customers: Ranked[];
};

const daysBetween = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));

function rank<T>(rows: readonly T[], of: (r: T) => { key: string; label: string; value: string | null; id: string }): Ranked[] {
  const map = new Map<string, { label: string; value: Dec; ids: Set<string> }>();
  for (const r of rows) {
    const { key, label, value, id } = of(r);
    const e = map.get(key) ?? { label, value: ZERO, ids: new Set<string>() };
    e.value = e.value.plus(value ?? 0);
    e.ids.add(id);
    map.set(key, e);
  }
  return [...map].map(([key, e]) => ({ key, label: e.label, value: money(e.value), count: e.ids.size })).sort((a, b) => b.value - a.value || b.count - a.count || a.label.localeCompare(b.label));
}

/** `facts`: claims raised in the period, still open, or approved and not fully credited. Anything else is ignored. */
export function buildClaimsReport(facts: readonly ClaimFact[], f: { from: string; to: string; today: string }): ClaimsReport {
  const rows = facts.map((c): ClaimRow => {
    const claimed = sum(c.lines, (l) => l.claimed ?? 0);
    return {
      id: c.id, reference: c.reference, customerId: c.customerId, customer: c.customer, day: c.day, status: c.status, document: c.document,
      reasons: [...new Set(c.lines.map((l) => l.reason))], products: [...new Set(c.lines.map((l) => l.product))],
      claimed: money(claimed), unpriced: c.lines.filter((l) => l.claimed === null).length, approved: money(D(c.approved)), credited: money(D(c.credited)),
      // A rejected claim owes nothing, whatever was approved before.
      owed: c.status === "REJECTED" ? 0 : money(Prisma.Decimal.max(D(c.approved).minus(c.credited), 0)),
      open: isOpen(c.status), age: daysBetween(c.day, f.today), days: c.resolvedDay ? daysBetween(c.day, c.resolvedDay) : null,
    };
  });
  const inPeriod = new Set(facts.filter((c) => c.day >= f.from && c.day <= f.to).map((c) => c.id));
  const raised = facts.filter((c) => inPeriod.has(c.id));
  const left = (own: readonly ClaimFact[]) => money(sum(own, (c) => sum(c.lines, (l) => l.claimed ?? 0).minus(c.credited)));
  const open = rows.filter((r) => r.open);
  const settled = rows.filter((r) => inPeriod.has(r.id) && !r.open && r.days !== null);
  const lines = raised.flatMap((c) => c.lines.map((l) => ({ ...l, id: c.id })));
  return {
    raised: {
      claims: raised.length, claimed: money(sum(lines, (l) => l.claimed ?? 0)), credited: money(sum(raised, (c) => c.credited)), unpriced: lines.filter((l) => l.claimed === null).length,
      rejected: left(raised.filter((c) => c.status === "REJECTED")), settledWithout: left(raised.filter((c) => c.status === "RESOLVED" || c.status === "CLOSED")), open: left(raised.filter((c) => isOpen(c.status))),
      days: settled.length > 0 ? Math.round((settled.reduce((s, r) => s + r.days!, 0) / settled.length) * 10) / 10 : null, settled: settled.length,
    },
    now: {
      claims: open.length, claimed: money(sum(open, (r) => r.claimed)), oldest: open.length > 0 ? Math.max(...open.map((r) => r.age)) : null,
      ages: CLAIM_AGES.map((a, i) => { const own = open.filter((r) => r.age < a.to && r.age >= (i === 0 ? 0 : CLAIM_AGES[i - 1]!.to)); return { key: a.key, name: a.name, claims: own.length, claimed: money(sum(own, (r) => r.claimed)) }; }),
      owed: money(sum(rows, (r) => r.owed)), owedClaims: rows.filter((r) => r.owed > 0).length,
    },
    rows: rows.filter((r) => inPeriod.has(r.id) || r.open || r.owed > 0).sort((a, b) => Number(b.open) - Number(a.open) || b.claimed - a.claimed || a.day.localeCompare(b.day)),
    raisedIds: [...inPeriod],
    reasons: rank(lines, (l) => ({ key: l.reason, label: l.reason, value: l.claimed, id: l.id })),
    products: rank(lines, (l) => ({ key: l.productKey, label: l.product, value: l.claimed, id: l.id })),
    customers: rank(raised.flatMap((c) => c.lines.map((l) => ({ c, l }))), ({ c, l }) => ({ key: c.customerId, label: c.customer, value: l.claimed, id: c.id })),
  };
}

// -------------------------------------------------------- returned goods

/** One delivered line, rejected or not: without those that were accepted nobody can say how much of the deliveries came back. */
export type DeliveredLine = {
  id: string; orderId: string; reference: string; day: string; customerId: string; customer: string; productId: string | null; productKey: string; product: string; unit: string;
  accepted: string; rejected: string; price: string | null; reason: string; /** Somebody said what happened to the goods. */ recorded: boolean; thrown: string;
  /** Purchase cost a unit: null when unknown, undefined when the reader may not see costs. */ cost?: string | null;
  claim: { id: string; reference: string } | null;
};
export type Outcome = "stock" | "thrown" | "unknown";
export const OUTCOMES: Record<Outcome, string> = { stock: "Resold or back in stock", thrown: "Thrown away", unknown: "Not recorded" };
export type ReturnedRow = { id: string; orderId: string; reference: string; day: string; customer: string; product: string; unit: string; quantity: number; value: number | null; outcome: Outcome; thrownQuantity: number; loss: number | null; reason: string; claim: { id: string; reference: string } | null };
export type ReturnsReport = {
  /** At order price. back = stock + thrown + unknown. */
  lines: number; back: number; stock: number; thrown: number; unknown: number; unknownLines: number; thrownLines: number; unpriced: number;
  /** Share of everything delivered in the period, by value. */
  percent: number | null;
  /** The loss, USD at purchase cost; null when the reader may not see costs. */
  loss: number | null; /** Thrown away without a known cost: not in `loss`. */ lossUnknown: number;
  rows: ReturnedRow[]; reasons: Ranked[]; products: (Ranked & { percent: number | null })[]; customers: (Ranked & { percent: number | null })[];
};

export function buildReturnsReport(delivered: readonly DeliveredLine[], withCost: boolean): ReturnsReport {
  const back = delivered.filter((l) => D(l.rejected).greaterThan(0));
  const at = (l: DeliveredLine, quantity: Prisma.Decimal.Value) => D(quantity).times(l.price ?? 0);
  const value = (rows: readonly DeliveredLine[], of: (l: DeliveredLine) => Prisma.Decimal.Value) => money(sum(rows, (l) => at(l, of(l))));
  const thrownAway = back.filter((l) => l.recorded && D(l.thrown).greaterThan(0));
  const share = (rows: readonly DeliveredLine[]) => { const all = sum(rows, (l) => at(l, D(l.accepted).plus(l.rejected))); return all.isZero() ? null : Number(sum(rows, (l) => at(l, l.rejected)).dividedBy(all).times(100).toFixed(1)); };
  const shared = (ranked: Ranked[], keyOf: (l: DeliveredLine) => string) => ranked.map((r) => ({ ...r, percent: share(delivered.filter((l) => keyOf(l) === r.key)) }));
  const ranked = (keyOf: (l: DeliveredLine) => string, label: (l: DeliveredLine) => string) => rank(back, (l) => ({ key: keyOf(l), label: label(l), value: at(l, l.rejected).toString(), id: l.id }));
  return {
    lines: back.length, back: value(back, (l) => l.rejected),
    stock: value(back.filter((l) => l.recorded), (l) => D(l.rejected).minus(l.thrown)), thrown: value(thrownAway, (l) => l.thrown), unknown: value(back.filter((l) => !l.recorded), (l) => l.rejected),
    unknownLines: back.filter((l) => !l.recorded).length, thrownLines: thrownAway.length, unpriced: back.filter((l) => l.price === null).length,
    percent: share(delivered),
    loss: withCost ? money(sum(thrownAway, (l) => D(l.thrown).times(l.cost ?? 0))) : null, lossUnknown: withCost ? thrownAway.filter((l) => l.cost == null).length : 0,
    rows: back.map((l): ReturnedRow => ({
      id: l.id, orderId: l.orderId, reference: l.reference, day: l.day, customer: l.customer, product: l.product, unit: l.unit, quantity: Number(l.rejected), value: l.price === null ? null : money(at(l, l.rejected)),
      outcome: !l.recorded ? "unknown" : D(l.thrown).greaterThan(0) ? "thrown" : "stock", thrownQuantity: l.recorded ? Number(l.thrown) : 0,
      loss: !withCost || !l.recorded || l.cost == null ? null : money(D(l.thrown).times(l.cost)), reason: l.reason, claim: l.claim,
    })).sort((a, b) => b.day.localeCompare(a.day) || (b.value ?? 0) - (a.value ?? 0)),
    reasons: ranked((l) => l.reason, (l) => l.reason),
    products: shared(ranked((l) => l.productKey, (l) => l.product), (l) => l.productKey),
    customers: shared(ranked((l) => l.customerId, (l) => l.customer), (l) => l.customerId),
  };
}

// -------------------------------------------------------- what to decide

export type Tab = "overview" | "lost" | "claims" | "returns";
export type Credits = { notes: number; amount: number; /** Credit notes linked to no claim. */ unlinked: number; unlinkedAmount: number };
export type LossFinding = { key: string; title: string; detail: string; action: string; href: string; amount: number };
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
/** An open claim older than this has waited too long. */
export const CLAIM_LATE_DAYS = 7;

/** The most money first, nothing under a dollar. Estimates, disputes and facts stand side by side here; each says which it is. */
export function lossFindings(shortage: ShortageReport | null, claims: ClaimsReport | null, returns: ReturnsReport | null, credits: Credits | null, link: (tab: Tab, extra?: Record<string, string>) => string): LossFinding[] {
  const out: LossFinding[] = [];
  if (shortage && shortage.totals.lost > 0) {
    const half = productsForShare(shortage.products, 50);
    const top = shortage.products.slice(0, half);
    out.push({ key: "products", title: half === 1 ? `${top[0]!.product} makes half of the lost sales` : `${half} of ${shortage.products.length} short products make half of the lost sales`, detail: `Start with ${top.slice(0, 3).map((p) => p.product).join(", ")}. An estimate at order prices.`, action: "Buy more of these first.", href: link("lost"), amount: money(sum(top, (p) => p.lost)) });
    const again = shortage.products.slice(half).filter((p) => p.ordersShort >= REPEAT_ORDERS);
    if (again.length > 0) out.push({ key: "repeat", title: `${n(again.length, "other product")} short on ${REPEAT_ORDERS} or more orders`, detail: `Most often ${[...again].sort((a, b) => b.ordersShort - a.ordersShort)[0]!.product}. An estimate at order prices.`, action: "A habit, not an accident: agree it with the supplier.", href: link("lost"), amount: money(sum(again, (p) => p.lost)) });
  }
  if (claims) {
    const late = claims.rows.filter((c) => c.open && c.age > CLAIM_LATE_DAYS);
    if (late.length > 0) out.push({ key: "late", title: `${n(late.length, "claim")} open longer than ${CLAIM_LATE_DAYS} days`, detail: `Oldest ${Math.max(...late.map((c) => c.age))} days. In dispute, not agreed.`, action: "Accept or reject each one.", href: link("claims", { show: "open" }), amount: money(sum(late, (c) => c.claimed)) });
    if (claims.now.owed > 0) out.push({ key: "owed", title: `${n(claims.now.owedClaims, "claim")} approved but not credited in SAP`, detail: "The customer was promised this money.", action: "Make the credit note in SAP and record it here.", href: link("claims", { show: "owed" }), amount: claims.now.owed });
  }
  if (returns) {
    if (returns.unknown > 0) out.push({ key: "unknown", title: `${n(returns.unknownLines, "returned line")} with no outcome`, detail: "Resold, back in stock or thrown away? The loss is not known until somebody says. At order price.", action: "Record it on the order.", href: link("returns", { show: "unknown" }), amount: returns.unknown });
    if (returns.loss !== null && returns.loss > 0) out.push({ key: "thrown", title: `${n(returns.thrownLines, "returned line")} thrown away`, detail: `A real loss, at purchase cost.${returns.reasons[0] ? ` Most goods came back for: ${returns.reasons[0].label.toLowerCase()}.` : ""}`, action: "Check quality before loading.", href: link("returns", { show: "thrown" }), amount: returns.loss });
  }
  if (credits && credits.unlinked > 0) out.push({ key: "credits", title: `${n(credits.unlinked, "SAP credit note")} linked to no claim`, detail: "Nobody can see what this money was given back for.", action: "Link each one to its claim.", href: "/returns-credits", amount: credits.unlinkedAmount });
  return out.filter((f) => f.amount >= 1).sort((a, b) => b.amount - a.amount);
}
