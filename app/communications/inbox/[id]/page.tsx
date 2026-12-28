import { Trail } from "@/components/system/trail";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import Sidebar from "../../../components/sidebar";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { customerConversation } from "@/lib/assistant/messages";
import { isEmailRunningInMockMode, isWhatsAppRunningInMockMode } from "@/lib/channels/get-adapter";
import { ReplyPanel } from "./reply-panel";
import ReviewPanel from "./review-panel";

/**
 * Milestone 10 (Communication Channels & Fulfilment). One MessageIntake's
 * review page -- the server shell (auth + id validation + layout), same
 * split as app/fulfilment/[id]/page.tsx + PickingPanel. All the actual
 * review actions live in ReviewPanel (client), since each one is a
 * mutation needing immediate feedback.
 */
export const instant = false;

type RouteParams = { params: Promise<{ id: string }> };

export default async function MessageIntakeReviewPage({ params }: RouteParams) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  if (!isValidId(id)) {
    notFound();
  }

  const m = await prisma.messageIntake.findUnique({ where: { id }, select: { channel: true, status: true, customerId: true, replyDraft: true, needsPersonBecause: true, linkedQuotation: { select: { id: true, quotationNumber: true, status: true } } } });
  if (!m) notFound();
  const history = m.customerId ? await customerConversation(m.customerId) : [];
  const sendProblem =
    m.channel === "MANUAL" ? "This was a call or a visit, so there is nowhere to send it. Copy the reply."
    : m.channel === "EMAIL" && isEmailRunningInMockMode() ? "Email sending is not connected to SalesFlow. Copy the reply and send it from your mailbox."
    : m.channel === "WHATSAPP" && isWhatsAppRunningInMockMode() ? "WhatsApp sending is not connected to SalesFlow. Copy the reply and send it from your phone."
    : null;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Receive", "Message inbox", "Review"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Review Message</h2>
          </div>
          <Link
            href="/communications/inbox"
            className="flex items-center gap-2 rounded-lg border border-gray-200 px-4 py-2.5 text-xs font-semibold text-gray-600 transition hover:bg-gray-50"
          >
            <ArrowLeft size={15} />
            Back to Inbox
          </Link>
        </header>

        <div className="space-y-6 p-8">
          <ReplyPanel key={`${m.status}:${history.length}`} intakeId={id} channel={m.channel} history={history} draft={m.replyDraft ?? ""} because={m.status === "RECEIVED" ? m.needsPersonBecause : null} quotation={m.linkedQuotation ? { id: m.linkedQuotation.id, number: m.linkedQuotation.quotationNumber, status: m.linkedQuotation.status } : null} sendProblem={sendProblem} />
          <ReviewPanel messageIntakeId={id} />

          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">
            <p>Willsgrove SalesFlow © 2026</p>
            <p>Sales Operations Platform · Harare</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
