"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bot, Loader2, Send, UserRound } from "lucide-react";
import type { ChatMessage } from "@/lib/assistant/messages";
import { portalDateTime } from "@/lib/portal/format";

const STARTERS = ["Where are my orders?", "Show my invoices", "What is the status of my claims?"];

/** Milestone 70 -- the customer's conversation with Willsgrove: the assistant answers at once, a person when it cannot. */
export function Chat({ initial, showPrices }: { initial: ChatMessage[]; showPrices: boolean }) {
  const router = useRouter();
  const [messages, setMessages] = useState(initial);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Braces matter: newer browsers return a promise here, which React would take for a clean-up function.
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);
  // A person's reply appears without reloading, only while the page is in view.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const body = (await fetch("/api/portal/messages").then((r) => r.json()).catch(() => null)) as { success?: boolean; messages?: ChatMessage[] } | null;
      if (body?.success && body.messages) setMessages((now) => (body.messages!.length > 0 && body.messages!.at(-1)!.id !== now.at(-1)?.id ? body.messages! : now));
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  async function send(value: string, person = false) {
    const message = value.trim();
    if (!message || busy) return;
    const k = key ?? crypto.randomUUID();
    setKey(k);
    setBusy(message);
    setError(null);
    try {
      const res = await fetch("/api/portal/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: k, text: message, person }) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string; messages?: ChatMessage[] } | null;
      if (!res.ok || !body?.success || !body.messages) {
        setText(message);
        setError(body?.message ?? "Your message could not be sent. Try again.");
        return;
      }
      setMessages(body.messages);
      setText("");
      setKey(null);
      router.refresh();
    } catch {
      setText(message);
      setError("No connection. Try again: it will not be sent twice.");
    } finally {
      setBusy(null);
      box.current?.focus();
    }
  }

  const starters = [...STARTERS, ...(showPrices ? ["Price of "] : []), "Quote for "];
  return (
    <div className="flex h-[calc(100dvh-13rem)] min-h-96 flex-col overflow-hidden rounded-lg border border-[#E1E7E2] bg-white">
      <div className="flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-label="Conversation" tabIndex={0}>
        {messages.length === 0 ? <Bubble from="ASSISTANT" text={`Hello. I can tell you where an order is, look up an invoice or a claim, ${showPrices ? "give you a price, " : ""}and prepare a quotation. If I cannot answer, I pass it to the Willsgrove team.`} /> : null}
        {messages.map((m) => (
          <Bubble key={m.id} from={m.from} text={m.text} at={m.at}>
            {m.orderId ? <Link href={`/portal/orders/${m.orderId}`} className="mt-2 inline-flex min-h-9 items-center rounded-lg bg-white px-3 text-sm font-semibold text-[#173D2E] ring-1 ring-[#C9D5C3] hover:bg-[#F1F5F1]">Open the order</Link> : null}
            {m.quotationId ? <QuotationLink id={m.quotationId} ready={/is ready/.test(m.text)} /> : null}
          </Bubble>
        ))}
        {busy ? (
          <>
            <Bubble from="CUSTOMER" text={busy} />
            <p role="status" className="flex items-center gap-2 text-sm text-[#5E6B63]"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Looking it up</p>
          </>
        ) : null}
        <div ref={end} />
      </div>
      <div className="border-t border-[#E1E7E2] p-3">
        {error ? <p role="alert" className="mb-2 text-sm font-semibold text-red-800">{error}</p> : null}
        <div className="mb-2 flex flex-wrap gap-2">
          {starters.map((s) => (
            <button key={s} type="button" disabled={busy !== null} onClick={() => { if (s.endsWith(" ")) { setText(s); box.current?.focus(); } else void send(s); }} className="min-h-8 rounded-full border border-[#C9D5C3] px-2.5 text-xs text-[#173D2E] hover:bg-[#F1F5F1] disabled:opacity-50">{s.endsWith(" ") ? `${s.trim()}…` : s}</button>
          ))}
        </div>
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <label className="flex-1"><span className="sr-only">Your message</span>
            <textarea ref={box} value={text} rows={2} maxLength={4000} placeholder="Write your question. For a quotation, put one product per line." onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); } }} className="w-full resize-none rounded-xl border border-[#B9C6BC] px-3 py-1.5 text-base text-[#17251E] sm:text-sm" />
          </label>
          <button type="submit" disabled={busy !== null || text.trim() === ""} className="flex min-h-9 items-center gap-2 rounded-xl bg-[#173D2E] px-4 font-semibold text-white hover:bg-[#1F4D3A] disabled:opacity-50"><Send className="h-4 w-4" aria-hidden /><span className="max-sm:sr-only">Send</span></button>
        </form>
        <button type="button" disabled={busy !== null} onClick={() => void send(text.trim() || "Please ask someone to contact me.", true)} className="mt-1.5 text-sm font-semibold text-[#1F7A4D] hover:underline disabled:opacity-50">Ask a person instead</button>
      </div>
    </div>
  );
}

/** Until Willsgrove has issued it there is nothing to open yet. */
function QuotationLink({ id, ready }: { id: string; ready: boolean }) {
  return ready ? <Link href={`/portal/quotations/${id}`} className="mt-2 inline-flex min-h-9 items-center rounded-lg bg-[#173D2E] px-3 text-sm font-semibold text-white hover:bg-[#1F4D3A]">Open the quotation</Link> : null;
}

function Bubble({ from, text, at, children }: { from: ChatMessage["from"]; text: string; at?: string; children?: React.ReactNode }) {
  const mine = from === "CUSTOMER";
  return (
    <div className={`flex gap-2 ${mine ? "justify-end" : ""}`}>
      {mine ? null : <span className={`mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${from === "STAFF" ? "bg-[#C2410C] text-white" : "bg-[#173D2E] text-white"}`}>{from === "STAFF" ? <UserRound className="h-4 w-4" aria-hidden /> : <Bot className="h-4 w-4" aria-hidden />}</span>}
      <div className={`max-w-[85%] rounded-lg px-3 py-1.5 text-sm sm:max-w-[70%] ${mine ? "bg-[#173D2E] text-white" : from === "STAFF" ? "bg-[#FFF4EC] text-[#17251E]" : "bg-[#F1F5F1] text-[#17251E]"}`}>
        <p className={`text-xs font-semibold ${mine ? "text-[#C5DACD]" : "text-[#5E6B63]"}`}>{mine ? "You" : from === "STAFF" ? "Willsgrove" : "Assistant"}{at ? ` · ${portalDateTime(at)}` : ""}</p>
        <p className="whitespace-pre-wrap break-words">{text}</p>
        {children}
      </div>
    </div>
  );
}
