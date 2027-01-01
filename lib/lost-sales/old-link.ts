/** Milestone 95 -- old addresses of the Lost sales pages keep their dates and filters. */
const NEW_NAMES: Record<string, string> = { dateFrom: "from", dateTo: "to", customerId: "customer", productId: "product", from: "from", to: "to", customer: "customer", product: "product", currency: "currency" };
export function lostSalesLink(tab: string, params: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams({ tab });
  for (const [key, v] of Object.entries(params)) { const value = Array.isArray(v) ? v[0] : v; if (value && NEW_NAMES[key]) q.set(NEW_NAMES[key], value); }
  return `/lost-sales?${q}`;
}
