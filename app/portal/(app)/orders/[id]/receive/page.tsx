import Link from "next/link";
import { notFound } from "next/navigation";
import { isValidId } from "@/lib/http";
import { requirePortalPage } from "@/lib/portal/guard";
import { loadReceiving } from "@/lib/portal/receiving";
import { portalDateTime } from "@/lib/portal/format";
import { PortalFrame } from "../../../../_components/frame";
import { ReceiptForm } from "../../../../_components/receipt-form";

/** Milestone 68 -- confirm a delivery, or claim on the invoice of a delivered order. */
export const instant = false;

export default async function ReceivePage({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePortalPage();
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const r = await loadReceiving(principal, id);
  if (!r) notFound();
  const next = r.toConfirm[0] ?? null;
  const lines = next?.lines ?? r.claimable;
  return (
    <PortalFrame principal={principal} active="orders" confirming>
      <Link href={`/portal/orders/${r.orderId}`} className="text-sm font-semibold text-[#1F7A4D] hover:underline">← Order {r.reference}</Link>
      <h1 className="mt-2 text-2xl font-bold text-[#17251E]">{next ? "Confirm your delivery" : "Claim on your invoice"}</h1>
      <p className="mb-4 text-sm text-[#5E6B63]">
        {r.customerPoReference ? `Your PO ${r.customerPoReference}. ` : ""}
        {next ? `${next.departedAt ? `Left Willsgrove ${portalDateTime(next.departedAt)}. ` : ""}Fill in only the lines with a problem. Everything else counts as received in good order.${r.toConfirm.length > 1 ? ` There ${r.toConfirm.length === 2 ? "is 1 more delivery" : `are ${r.toConfirm.length - 1} more deliveries`} after this one.` : ""}` : "Fill in only the lines you claim on. Willsgrove checks each claim before it is approved."}
      </p>
      {lines.length > 0 ? (
        <ReceiptForm key={next?.id ?? "claim"} orderId={r.orderId} dispatchId={next?.id ?? null} lines={lines} currency={r.currency} showPrices={principal.pricesVisible} receiver={principal.accountName} />
      ) : (
        <p className="rounded-2xl border border-[#E1E7E2] bg-white p-6 text-[#3D4A42]">{r.delivered.length > 0 ? "There is nothing left to claim on this order." : "This order has not left Willsgrove yet. You can confirm it once it is on its way."}</p>
      )}
    </PortalFrame>
  );
}
