import Link from "next/link";
import { notFound } from "next/navigation";
import { isValidId } from "@/lib/http";
import { requirePortalPage } from "@/lib/portal/guard";
import { getDraft } from "@/lib/portal/ordering";
import { PortalFrame } from "../../../_components/frame";
import { DraftEditor } from "./draft-editor";

/** Milestone 54 -- edit and submit one of this login's own unfinished orders. */
export const instant = false;

export default async function PortalDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePortalPage();
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const draft = await getDraft(principal, id);
  if (!draft) notFound();
  return (
    <PortalFrame principal={principal} active="draft">
      <Link href="/portal" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
        ← Home
      </Link>
      <h1 className="mt-2 text-2xl font-bold text-[#17251E]">New order</h1>
      <p className="text-sm text-[#5E6B63]">For {principal.customerName}. Willsgrove checks and accepts every order before it is picked.</p>
      <DraftEditor draft={draft} pricesVisible={principal.pricesVisible} />
    </PortalFrame>
  );
}
