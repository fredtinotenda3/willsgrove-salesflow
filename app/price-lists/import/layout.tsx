import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { guardPrices } from "@/lib/pricing/guard";

/** Milestone 79 -- importing price lists needs the prices permission. The API routes refuse everyone else too. */
export const instant = false;

export default async function PriceListImportLayout({ children }: { children: ReactNode }) {
  if (!(await getCurrentUser())) redirect("/login");
  const guard = await guardPrices(null, "edit");
  if (guard.ok) return children;
  // The tab stays in the shared Pricing tab bar, so say why it is closed rather than bounce the person back.
  return (
    <main className="mx-auto max-w-lg p-8 text-sm text-[#17251E]">
      <h1 className="text-lg font-semibold">You cannot import price lists</h1>
      <p className="mt-2 text-[#5E6B63]">Importing changes the prices used on new orders. An administrator can switch on the Prices permission for you.</p>
      <Link href="/price-lists" className="mt-4 inline-block font-semibold text-[#315C43] underline">Back to price lists</Link>
    </main>
  );
}
