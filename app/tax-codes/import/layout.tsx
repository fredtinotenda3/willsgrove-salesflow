import type { ReactNode } from "react";
import { requireManagerPage } from "@/lib/auth/manager-page";

/** Milestone 79 -- importing tax codes is for managers and administrators. The API routes refuse everyone else too. */
export const instant = false;

export default async function TaxCodeImportLayout({ children }: { children: ReactNode }) {
  await requireManagerPage("/");
  return children;
}
