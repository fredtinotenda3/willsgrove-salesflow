import { isValidId } from "@/lib/http";
import { guardPrices } from "@/lib/pricing/guard";
import { getCostHistory } from "@/lib/pricing/price-admin";
import { json } from "@/lib/pricing/route-helpers";

export async function GET(_request: Request, context: { params: Promise<{ productId: string }> }) {
  const guard = await guardPrices(null, "edit");
  if (!guard.ok) return guard.response;
  const { productId } = await context.params;
  if (!isValidId(productId)) return json({ success: false, message: "Invalid product id." }, 400);
  return json({ success: true, history: await getCostHistory(productId) });
}
