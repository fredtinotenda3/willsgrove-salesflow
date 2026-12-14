/**
 * Milestone 20 -- who may change prices. Pure rules (no database).
 *
 * Everyone signed in can READ selling prices (a salesperson quotes them).
 * CHANGING a selling price or reading and changing buying costs needs the
 * prices permission: sales managers and administrators always have it, and an
 * administrator can grant it to a named user (the procurement desk) without
 * giving them a manager role. Buying costs are management data, so reading
 * them needs the same permission.
 */
export type PriceActor = { id: string; role: string; canManagePrices: boolean; status: string };

export function hasPricePermission(actor: Pick<PriceActor, "role" | "canManagePrices">): boolean {
  return actor.role === "SALES_MANAGER" || actor.role === "ADMINISTRATOR" || actor.canManagePrices;
}
