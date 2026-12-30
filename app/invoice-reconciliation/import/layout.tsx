import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";

/** Milestone 79 -- importing SAP invoices is for people allowed to verify them. The API routes refuse everyone else too. */
export const instant = false;

export default async function InvoiceImportLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!(await mayVerifyInvoices(user))) redirect("/invoice-reconciliation");
  return children;
}
