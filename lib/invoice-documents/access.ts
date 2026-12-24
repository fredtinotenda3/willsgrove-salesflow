import "server-only";
import { prisma } from "@/lib/prisma";
import { mayVerifyInvoicesRule } from "./access-rule";

/**
 * Milestone 50 -- who may verify or reject uploaded SAP invoices: sales managers and administrators, and users with
 * the canReconcileInvoices flag. Read from the database on every call (a flag removed by an admin applies on the
 * next action), and only for active users. Uploading needs no special permission.
 */
export async function mayVerifyInvoices(actor: { id: string; role: string }): Promise<boolean> {
  const u = await prisma.user.findUnique({ where: { id: actor.id }, select: { role: true, status: true, canReconcileInvoices: true } });
  return u !== null && mayVerifyInvoicesRule(u);
}
