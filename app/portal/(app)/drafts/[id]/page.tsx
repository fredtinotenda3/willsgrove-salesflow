import Link from "next/link";
import { notFound } from "next/navigation";
import { isValidId } from "@/lib/http";
import { requirePortalPage } from "@/lib/portal/guard";
import { getDraft } from "@/lib/portal/ordering";
import { frequentProducts } from "@/lib/portal/lists";
import { PortalFrame } from "../../../_components/frame";
import { DraftEditor } from "./draft-editor";

/** Milestone 54 -- edit and submit one of this login's own unfinished orders. */
export const instant = false;

export default async function PortalDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePortalPage();
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const [draft, frequent] = await Promise.all([getDraft(principal, id), frequentProducts(principal)]);
  if (!draft) notFound();
  return (
    <PortalFrame principal={principal} active="draft">
      <Link href="/portal" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
        ← Home
      </Link>
      <h1 className="mt-1 text-xl font-bold text-[#17251E]">
        {draft.corrects ? `Correct order ${draft.corrects.reference}` : "New order"} <span className="text-sm font-normal text-[#5E6B63]">for {principal.customerName}</span>
      </h1>
      {/* Keyed on the saved version, so a refresh after settling a line from the file shows the server's lines. */}
      <DraftEditor key={draft.updatedAt} draft={draft} pricesVisible={principal.pricesVisible} frequent={frequent} />
    </PortalFrame>
  );
}
