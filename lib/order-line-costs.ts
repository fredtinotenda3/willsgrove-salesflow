import "server-only";
import { prisma } from "@/lib/prisma";

export type OrderLineCost = { unitCost: string; source: string | null };

/** The buying cost frozen on each line of an order. Management data: callers must check the prices permission first. */
export async function getOrderLineCosts(orderId: string): Promise<Map<string, OrderLineCost>> {
  const rows = await prisma.orderLine.findMany({ where: { orderId, unitCost: { not: null } }, select: { id: true, unitCost: true, unitCostSource: true } });
  return new Map(rows.flatMap((r) => (r.unitCost ? [[r.id, { unitCost: r.unitCost.toString(), source: r.unitCostSource }] as [string, OrderLineCost]] : [])));
}
