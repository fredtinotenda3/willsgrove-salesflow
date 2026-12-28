import { requirePortalPage } from "@/lib/portal/guard";
import { portalConversation } from "@/lib/assistant/messages";
import { PortalFrame } from "../../_components/frame";
import { Chat } from "../../_components/chat";
import { MarkMessagesRead } from "../../_components/mark-messages-read";

/** Milestone 70 -- ask Willsgrove: the assistant answers from this customer's own records, a person when it cannot. */
export const instant = false;

export default async function PortalMessagesPage() {
  const principal = await requirePortalPage();
  const messages = await portalConversation(principal);
  return (
    <PortalFrame principal={principal} active="messages">
      <h1 className="mb-3 text-2xl font-bold text-[#17251E]">Ask Willsgrove</h1>
      <Chat initial={messages} showPrices={principal.pricesVisible} />
      <MarkMessagesRead />
    </PortalFrame>
  );
}
