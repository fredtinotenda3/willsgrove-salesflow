import type { BridgeKey, Summary } from "@/lib/insights/core";

/**
 * Milestone 89 -- the rows of the ordered-against-invoiced table: one per product and unit, with every reason it differs.
 * A product can differ for two reasons (some not supplied, the rest at another price), so it can be under two filters;
 * each filter shows only that reason's money, and adds up to the same step on the chart.
 */
export type ProductRow = {
  key: string;
  product: string;
  unit: string;
  ordered: string;
  invoiced: string;
  /** Share of the ordered quantity that was invoiced, 0-100; null when nothing was ordered or the invoice used another unit. */
  suppliedPercent: number | null;
  orderValue: string;
  invoiceValue: string;
  difference: string;
  reasons: Partial<Record<BridgeKey, string>>;
};

/** Units are compared the way buildInsight() groups them. */
const keyOf = (x: { product: string; unit: string }) => `${x.product}|${x.unit.toUpperCase()}`;
const cents = (v: string) => Math.round(Number(v) * 100);

export function productRows(summary: Pick<Summary, "products" | "bridge">): ProductRow[] {
  const reasons = new Map<string, Partial<Record<BridgeKey, string>>>();
  for (const step of summary.bridge) {
    for (const item of step.items) {
      const key = keyOf(item);
      const has = reasons.get(key) ?? {};
      has[step.key] = ((cents(has[step.key] ?? "0") + cents(item.amount)) / 100).toFixed(2);
      reasons.set(key, has);
    }
  }
  return summary.products
    .map((p) => {
      const key = keyOf(p);
      const ordered = Number(p.ordered);
      const why = reasons.get(key) ?? {};
      // Invoiced in another unit: the two quantities cannot be divided. Just under full is never shown as 100%.
      const share = (Number(p.invoiced) / ordered) * 100;
      return {
        key, product: p.product, unit: p.unit, ordered: p.ordered, invoiced: p.invoiced,
        suppliedPercent: ordered <= 0 || why.unit !== undefined ? null : share >= 100 ? 100 : Math.min(99, Math.round(share)),
        orderValue: p.orderValue, invoiceValue: p.invoiceValue, difference: p.difference, reasons: why,
      };
    })
    .sort((a, b) => Math.abs(Number(b.difference)) - Math.abs(Number(a.difference)) || a.product.localeCompare(b.product));
}
