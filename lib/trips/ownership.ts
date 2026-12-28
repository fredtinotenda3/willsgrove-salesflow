import "server-only";
import type { PrismaTransactionClient } from "@/lib/prisma";

/** What a person said about a truck is remembered on the truck. */
export async function rememberOwnershipTx(tx: PrismaTransactionClient, vehicleId: string, hired: boolean, hiredFrom: string | null, actorId: string): Promise<void> {
  const v = await tx.vehicle.findUnique({ where: { id: vehicleId }, select: { isHired: true, hiredFrom: true } });
  if (!v || (v.isHired === hired && (!hired || !hiredFrom || v.hiredFrom === hiredFrom))) return;
  await tx.vehicle.update({ where: { id: vehicleId }, data: { isHired: hired, ...(hired && hiredFrom ? { hiredFrom } : {}) } });
  await tx.auditEvent.create({ data: { actorId, action: "VEHICLE_OWNERSHIP_SET", entityType: "Vehicle", entityId: vehicleId, beforeData: v, afterData: { isHired: hired, hiredFrom } } });
}
