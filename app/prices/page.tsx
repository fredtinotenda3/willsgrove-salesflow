import { SectionTabs } from "@/components/system/section-tabs";
import { PRICING_TABS } from "@/lib/ui/navigation";
import { PageHeader } from "@/components/system/page-header";
import { Trail } from "@/components/system/trail";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { listSellingLists } from "@/lib/pricing/price-admin";
import Sidebar from "../components/sidebar";
import { PricesClient } from "./prices-client";

/**
 * Milestone 20 -- Prices: one simple place for the sales and procurement
 * desks to keep selling prices and buying costs. Everyone signed in can look
 * prices up; changing them needs the prices permission, which every API
 * re-checks on the server (this page only decides what to show).
 */
export const instant = false;

export default async function PricesPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const sp = await searchParams;
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const actor = await loadPriceActor(user.id);
  if (!actor) redirect("/login");
  const canEdit = hasPricePermission(actor);
  const lists = await listSellingLists();
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Set up", "Prices"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Prices</h2>
          </div>
        </header>
        <SectionTabs tabs={PRICING_TABS} current="/prices" label="Pricing" />
        <div className="space-y-6 p-8">
          <section>
            <PageHeader title="Prices" purpose="What we sell at and what we pay, in USD. Every change is recorded, and placed orders keep the price they were made with." />
          </section>
          <PricesClient lists={lists} canEdit={canEdit} initialTab={sp.tab === "buying" && canEdit ? "buying" : "selling"} initialQuery={(sp.q ?? "").slice(0, 120)} />
        </div>
      </main>
    </div>
  );
}
