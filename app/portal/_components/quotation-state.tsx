import type { PortalQuotationState } from "@/lib/portal/quotations";

const STATE: Record<PortalQuotationState, { label: string; cls: string }> = {
  OPEN: { label: "Waiting for your answer", cls: "bg-amber-100 text-amber-950" },
  ACCEPTED: { label: "Accepted", cls: "bg-[#DDEBE0] text-[#173D2E]" },
  DECLINED: { label: "Declined", cls: "bg-gray-200 text-gray-900" },
  EXPIRED: { label: "Expired", cls: "bg-gray-200 text-gray-900" },
};

export function QuotationState({ state }: { state: PortalQuotationState }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATE[state].cls}`}>{STATE[state].label}</span>;
}
