import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { loadDespatchSheet } from "@/lib/trips/despatch";
import { Trail } from "@/components/system/trail";
import Sidebar from "../../../components/sidebar";
import { getSettingValues } from "@/lib/admin/settings-store";
import { hasTripCashPermission } from "@/lib/trips/rules";
import { loadTripCashActor } from "@/lib/trips/service";
import { TruckOwner } from "../truck-owner";
import { SheetForm } from "./sheet-form";

/** Milestone 60 -- the trip's Despatch Sheet, on screen and on paper in the layout the loaders use. */
export const instant = false;

export default async function DespatchSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const [sheet, actor, settings] = await Promise.all([loadDespatchSheet(id), loadTripCashActor(user.id), getSettingValues()]);
  if (!sheet) notFound();
  const canCash = actor !== null && hasTripCashPermission(actor);
  const usualHire = (settings["trips.hiredTruckRateUsd"] ?? 0) > 0 ? String(settings["trips.hiredTruckRateUsd"]) : "";

  return (
    <div className="min-h-screen bg-[#F7F8F6] print:bg-white">
      <div className="print:hidden"><Sidebar /></div>
      <main className="min-h-screen md:pl-65 print:min-h-0 print:pl-0">
        <header className="flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8 print:hidden">
          <div>
            <Trail parts={["Deliver", "Trips", sheet.reference, "Despatch sheet"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Despatch sheet</h2>
          </div>
          <Link href={`/trips/${sheet.tripId}`} className="text-xs font-semibold text-[#173D2E] hover:underline">Back to trip {sheet.reference}</Link>
        </header>
        <div className="mx-auto max-w-5xl p-4 sm:p-8 print:max-w-none print:p-0">
          {canCash && !sheet.cancelled && !sheet.settled ? (
            <div className="mb-3 rounded-xl border border-[#E8EBE6] bg-white px-4 py-3 print:hidden">
              <TruckOwner key={sheet.hire ?? "ours"} tripId={sheet.tripId} hired={sheet.hire !== null} amount={sheet.hire ?? ""} usual={usualHire} />
            </div>
          ) : null}
          <SheetForm key={sheet.version} sheet={sheet} />
        </div>
      </main>
    </div>
  );
}
