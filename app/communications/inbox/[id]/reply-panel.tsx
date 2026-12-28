"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bot, Copy, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { sendJson } from "@/app/components/use-json-action";
import type { ChatMessage } from "@/lib/assistant/messages";

const WHEN = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const WAY: Record<string, string> = { EMAIL: "email", WHATSAPP: "WhatsApp", PORTAL: "portal", MANUAL: "call or visit" };

/** Milestone 70 -- the conversation with this customer, a reply prepared from their records, and Send. Nothing leaves without Send. */
export function ReplyPanel({ intakeId, channel, history, draft, because, quotation, sendProblem }: { intakeId: string; channel: string; history: ChatMessage[]; draft: string; because: string | null; quotation: { id: string; number: string; status: string } | null; /** Why Send cannot work here; the reply can still be copied. */ sendProblem: string | null }) {
  const router = useRouter();
  const [text, setText] = useState(draft);
  const [why, setWhy] = useState(because);
  const [busy, setBusy] = useState<"suggest" | "send" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);

  async function suggest() {
    setBusy("suggest");
    setError(null);
    const r = await sendJson(`/api/channels/intake/${intakeId}/suggest`, "POST", {});
    setBusy(null);
    if (!r.ok) return setError(r.message || "A reply could not be prepared.");
    setText(String(r.data.draft ?? ""));
    setWhy((r.data.because as string | null) ?? null);
    router.refresh();
  }
  async function send() {
    const k = key ?? crypto.randomUUID();
    setKey(k);
    setBusy("send");
    setError(null);
    const r = await sendJson(`/api/channels/intake/${intakeId}/reply`, "POST", { key: k, text });
    setBusy(null);
    if (!r.ok) return setError(r.message || "The reply could not be sent.");
    if (r.data.sent) toast.success("Reply sent");
    else toast.error("The reply is saved, but sending failed. See Sent messages to send it again.");
    setKey(null);
    setText("");
    setWhy(null);
    router.refresh();
  }

  return (
    <section className="rounded-xl border border-[#E8EBE6] bg-white p-5">
      <h2 className="text-sm font-bold text-[#17251E]">Reply</h2>
      {history.length > 0 ? (
        <ol className="mt-3 max-h-80 space-y-2 overflow-y-auto border-b border-[#EEF1ED] pb-3" aria-label="Messages with this customer">
          {history.map((m) => (
            <li key={m.id} className={`max-w-3xl rounded-lg px-3 py-2 text-xs ${m.from === "CUSTOMER" ? "bg-[#F1F5F1]" : "ml-auto bg-[#E8F1EA]"}`}>
              <p className="font-semibold text-[#5E6B63]">{m.from === "CUSTOMER" ? "Customer" : m.from === "ASSISTANT" ? "Assistant" : "Willsgrove"} · {WHEN.format(new Date(m.at))} · {WAY[m.channel] ?? m.channel}</p>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-[#17251E]">{m.text}</p>
            </li>
          ))}
        </ol>
      ) : null}
      {why ? <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">{why}</p> : null}
      {quotation ? <p className="mt-2 text-xs">Quotation <Link href={`/quotations/${quotation.id}`} className="font-semibold text-[#173D2E] underline">{quotation.number}</Link> ({quotation.status.toLowerCase()}){quotation.status === "DRAFT" ? channel === "PORTAL" ? ": check it and issue it. The customer is told in the portal when you do." : ": check it and issue it, then send it with your reply." : "."}</p> : null}
      <label className="mt-3 block text-xs text-[#5E6B63]">Your reply
        <textarea value={text} rows={8} maxLength={10000} onChange={(e) => setText(e.target.value)} className="mt-1 w-full rounded-lg border border-[#C9D5C3] px-3 py-2 text-sm text-[#17251E]" />
      </label>
      {error ? <p role="alert" className="mt-2 text-xs font-semibold text-red-800">{error}</p> : null}
      {sendProblem ? <p className="mt-2 text-xs text-amber-900">{sendProblem}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy !== null} onClick={() => void suggest()} className="inline-flex items-center gap-1.5 rounded-lg border border-[#173D2E] bg-white px-3 py-2 text-xs font-semibold text-[#173D2E] hover:bg-[#F1F5F1] disabled:opacity-60">{busy === "suggest" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Bot size={14} aria-hidden />}Prepare a reply from the records</button>
        {sendProblem ? (
          <button type="button" disabled={text.trim() === ""} onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Could not copy. Select the text instead."))} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"><Copy size={14} aria-hidden />Copy the reply</button>
        ) : (
          <button type="button" disabled={busy !== null || text.trim() === ""} onClick={() => void send()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">{busy === "send" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Send size={14} aria-hidden />}Send by {WAY[channel] ?? channel}</button>
        )}
      </div>
    </section>
  );
}
