import "server-only";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";

/** Cost, margin and contribution: the same rule as the trip and order pages. */
export async function maySeeCosts(userId: string): Promise<boolean> {
  const actor = await loadPriceActor(userId);
  return actor !== null && hasPricePermission(actor);
}
