import type { ReactNode } from "react";
import { requireManagerPage } from "@/lib/auth/manager-page";

/** Milestone 72 -- importing the item master is for managers and administrators. The API routes refuse everyone else too. */
export const instant = false;

export default async function ItemMasterImportLayout({ children }: { children: ReactNode }) {
  await requireManagerPage("/products");
  return children;
}
