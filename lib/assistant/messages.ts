import "server-only";
import { prisma } from "@/lib/prisma";
import { isUniqueViolation, TRANSACTION_OPTIONS } from "@/lib/orders";
import { getSettingValues } from "@/lib/admin/settings-store";
import { isEmailRunningInMockMode, isWhatsAppRunningInMockMode } from "@/lib/channels/get-adapter";
import { matchCustomerForAddress } from "@/lib/channels/match-customer";
import { attemptSend } from "@/lib/communications/dispatcher";
import { portalSystemUserId } from "@/lib/portal/ordering";
import { portalRateLimit } from "@/lib/portal/rate-limit";
import type { PortalPrincipal } from "@/lib/portal/session";
import { answer, type Answer } from "./answer";
import { understand } from "./understand";

/**
 * Milestone 70 -- conversations with customers, in the message inbox and outbox that already exist: what a customer
 * writes is a MessageIntake, what is answered is an OutboundMessage that points back at it. A portal message the
 * assistant answers in full is closed as ANSWERED; one that needs a person stays RECEIVED in the inbox, with the reason.
 *
 * Who is asking: in the portal, the signed-in login. An email or WhatsApp sender can be imitated, so for those the
 * assistant only prepares a draft, for the customer staff know the message is from, and a person sends it.
 */
type Fail = { ok: false; status: number; message: string };
export const MAX_MESSAGE_CHARS = 4000;
const LIMIT = { perAccount: 40, windowMs: 10 * 60 * 1000 };

export type ChatMessage = { id: string; from: "CUSTOMER" | "ASSISTANT" | "STAFF"; text: string; at: string; orderId: string | null; quotationId: string | null; channel: string };

/** Every message with one customer, both ways and over every channel, oldest first. */
async function conversation(customerId: string, only: { channel?: "PORTAL" }, take: number): Promise<ChatMessage[]> {
  const where = { customerId, isDemo: false, ...(only.channel ? { channel: only.channel } : {}) };
  const [inbound, outbound] = await Promise.all([
    prisma.messageIntake.findMany({ where: { ...where, status: { notIn: ["DUPLICATE"] } }, orderBy: { receivedAt: "desc" }, take, select: { id: true, bodyText: true, subject: true, receivedAt: true, linkedOrderId: true, channel: true } }),
    prisma.outboundMessage.findMany({ where: { ...where, status: "SENT" }, orderBy: { createdAt: "desc" }, take, select: { id: true, bodyText: true, createdAt: true, type: true, relatedOrderId: true, relatedQuotationId: true, channel: true } }),
  ]);
  return [
    ...inbound.map((m): ChatMessage => ({ id: m.id, from: "CUSTOMER", text: m.bodyText ?? m.subject ?? "", at: m.receivedAt.toISOString(), orderId: null, quotationId: null, channel: m.channel })),
    ...outbound.map((m): ChatMessage => ({ id: m.id, from: m.type === "ASSISTANT_REPLY" ? "ASSISTANT" : "STAFF", text: m.bodyText, at: m.createdAt.toISOString(), orderId: m.relatedOrderId, quotationId: m.relatedQuotationId, channel: m.channel })),
  ].sort((a, b) => a.at.localeCompare(b.at)).slice(-take);
}

export const portalConversation = (p: PortalPrincipal) => conversation(p.customerId, { channel: "PORTAL" }, 60);
export const customerConversation = (customerId: string) => conversation(customerId, {}, 20);

export const unreadPortalMessages = (p: PortalPrincipal) => prisma.outboundMessage.count({ where: { customerId: p.customerId, channel: "PORTAL", readByCustomerAt: null } });
export const markPortalMessagesRead = (p: PortalPrincipal) => prisma.outboundMessage.updateMany({ where: { customerId: p.customerId, channel: "PORTAL", readByCustomerAt: null }, data: { readByCustomerAt: new Date() } });

/** A customer writes in the portal. A repeated send (same key) gives the first answer again. */
export async function sendPortalMessage(p: PortalPrincipal, input: { key: string; text: string; person?: boolean }): Promise<{ ok: true; messages: ChatMessage[] } | Fail> {
  const text = input.text.trim();
  if (!text) return { ok: false, status: 400, message: "Write a message first." };
  if (text.length > MAX_MESSAGE_CHARS) return { ok: false, status: 400, message: `A message can hold ${MAX_MESSAGE_CHARS} characters.` };
  const rate = await portalRateLimit(`message:${p.accountId}`, LIMIT.perAccount, LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "That is a lot of messages. Please wait a few minutes." };
  const systemUserId = await portalSystemUserId();
  let intakeId: string;
  try {
    intakeId = (await prisma.messageIntake.create({ data: { channel: "PORTAL", externalMessageId: `portal:${p.accountId}:${input.key}`, fromAddress: p.email, fromDisplayName: p.accountName, bodyText: text, receivedAt: new Date(), customerId: p.customerId, portalAccountId: p.accountId }, select: { id: true } })).id;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: true, messages: await portalConversation(p) };
    throw error;
  }

  let a: Answer;
  try {
    const answers = (await getSettingValues())["assistant.portalAnswers"] === 1;
    a = input.person || !answers
      ? { text: "Your message is with the Willsgrove team. They will answer you here.", needsPerson: input.person ? "The customer asked for a person." : "The assistant is switched off.", orderId: null, quotationId: null }
      : await answer(p, await understand(text), { actorId: systemUserId, portal: true });
  } catch (error) {
    console.error("The portal assistant failed:", error);
    a = { text: "I could not look that up just now. I have passed your message to the Willsgrove team; they will answer you here.", needsPerson: "The assistant could not answer (see the server log).", orderId: null, quotationId: null };
  }

  await prisma.$transaction(async (tx) => {
    await tx.outboundMessage.create({ data: { type: "ASSISTANT_REPLY", channel: "PORTAL", status: "SENT", sentAt: new Date(), idempotencyKey: `MSG-ASSISTANT-${intakeId}`, customerId: p.customerId, bodyText: a.text, triggeredById: systemUserId, inReplyToId: intakeId, relatedOrderId: a.orderId, relatedQuotationId: a.quotationId, attemptCount: 1 } });
    await tx.messageIntake.update({ where: { id: intakeId }, data: { status: a.needsPerson ? "RECEIVED" : "ANSWERED", needsPersonBecause: a.needsPerson?.slice(0, 500) ?? null, linkedOrderId: a.orderId, linkedQuotationId: a.quotationId } });
    if (a.needsPerson) {
      const customer = await tx.customer.findUnique({ where: { id: p.customerId }, select: { accountManagerId: true } });
      const staff = await tx.user.findMany({ where: { status: "ACTIVE", OR: [{ role: { in: ["SALES_MANAGER", "ADMINISTRATOR"] } }, ...(customer?.accountManagerId ? [{ id: customer.accountManagerId }] : [])] }, select: { id: true } });
      await tx.notification.createMany({ data: staff.map((s) => ({ userId: s.id, type: "CHANNEL_INTAKE_RECEIVED" as const, title: `${p.customerName} wrote in the portal`, message: a.needsPerson!, link: `/communications/inbox/${intakeId}` })) });
    }
  }, TRANSACTION_OPTIONS);
  return { ok: true, messages: await portalConversation(p) };
}

/** An address added to a customer after the message came is recognised now. */
async function knowSender(intakeId: string): Promise<void> {
  const m = await prisma.messageIntake.findUnique({ where: { id: intakeId }, select: { customerId: true, channel: true, fromAddress: true } });
  if (!m || m.customerId || (m.channel !== "EMAIL" && m.channel !== "WHATSAPP")) return;
  const found = await matchCustomerForAddress(m.fromAddress, m.channel);
  if (found?.customerId) await prisma.messageIntake.update({ where: { id: intakeId }, data: { customerId: found.customerId, customerContactId: found.customerContactId } });
}

/** Prepares a reply for a person to check. Never sends. A quotation already prepared for this message is not made twice. */
export async function suggestReply(intakeId: string, actorId: string): Promise<{ ok: true; draft: string; because: string | null } | Fail> {
  await knowSender(intakeId);
  const m = await prisma.messageIntake.findUnique({ where: { id: intakeId }, select: { bodyText: true, subject: true, fromDisplayName: true, fromAddress: true, linkedQuotationId: true, customerContactId: true, replyDraft: true, needsPersonBecause: true, customer: { select: { id: true, name: true, status: true, portalPricesVisible: true } } } });
  if (!m) return { ok: false, status: 404, message: "Message not found." };
  if (!m.customer) return { ok: false, status: 409, message: "The sender is not a known customer. Add this address to the customer first, then prepare a reply." };
  if (m.linkedQuotationId && m.replyDraft) return { ok: true, draft: m.replyDraft, because: m.needsPersonBecause };
  const scope: PortalPrincipal = { sessionId: "", accountId: "", accountName: m.fromDisplayName ?? "", email: m.fromAddress, customerId: m.customer.id, customerName: m.customer.name, pricesVisible: m.customer.portalPricesVisible };
  const asked = await understand([m.subject, m.bodyText].filter(Boolean).join("\n"));
  // A quotation this message already led to is not prepared a second time.
  const a = asked.intent === "QUOTE" && m.linkedQuotationId ? { text: "We are checking your quotation and will send it to you.", needsPerson: "The quotation is already prepared.", orderId: null, quotationId: m.linkedQuotationId } : await answer(scope, asked, { actorId, portal: false, customerContactId: m.customerContactId });
  const draft = `Good day${m.fromDisplayName ? ` ${m.fromDisplayName.split(" ")[0]}` : ""},\n\n${a.text}\n\nRegards,\nWillsgrove`;
  await prisma.messageIntake.update({ where: { id: intakeId }, data: { replyDraft: draft, needsPersonBecause: a.needsPerson?.slice(0, 500) ?? null, ...(a.quotationId ? { linkedQuotationId: a.quotationId } : {}) } });
  return { ok: true, draft, because: a.needsPerson };
}

/** A person answers. The reply goes back the way the message came; it is on record whether or not it could be sent. */
export async function sendStaffReply(intakeId: string, input: { key: string; text: string }, actorId: string): Promise<{ ok: true; sent: boolean } | Fail> {
  const text = input.text.trim();
  if (!text) return { ok: false, status: 400, message: "Write the reply first." };
  if (text.length > 10_000) return { ok: false, status: 400, message: "The reply is too long." };
  await knowSender(intakeId);
  const m = await prisma.messageIntake.findUnique({ where: { id: intakeId }, select: { channel: true, status: true, subject: true, fromAddress: true, customerId: true, customerContactId: true, linkedOrderId: true, linkedQuotationId: true, isDemo: true } });
  if (!m) return { ok: false, status: 404, message: "Message not found." };
  if (!m.customerId) return { ok: false, status: 409, message: "The sender is not a known customer, so a reply cannot be kept with the customer. Add this address to the customer first." };
  if (m.channel === "MANUAL") return { ok: false, status: 409, message: "This was a call or a visit: there is no address to reply to." };
  // The stand-in senders used without a provider would report a message as sent that never left.
  if ((m.channel === "EMAIL" && isEmailRunningInMockMode()) || (m.channel === "WHATSAPP" && isWhatsAppRunningInMockMode())) return { ok: false, status: 409, message: `${m.channel === "EMAIL" ? "Email" : "WhatsApp"} sending is not connected to SalesFlow. Copy the reply and send it from your own ${m.channel === "EMAIL" ? "mailbox" : "phone"}.` };
  const portal = m.channel === "PORTAL";
  try {
    const id = await prisma.$transaction(async (tx) => {
      const o = await tx.outboundMessage.create({ data: { type: "STAFF_REPLY", channel: m.channel, idempotencyKey: `MSG-REPLY-${intakeId}-${input.key}`, customerId: m.customerId!, customerContactId: m.customerContactId, toAddress: portal ? null : m.fromAddress, subject: portal ? null : `Re: ${(m.subject ?? "your message").replace(/^(re:\s*)+/i, "")}`.slice(0, 300), bodyText: text, triggeredById: actorId, inReplyToId: intakeId, relatedOrderId: m.linkedOrderId, relatedQuotationId: m.linkedQuotationId, isDemo: m.isDemo, ...(portal ? { status: "SENT" as const, sentAt: new Date(), attemptCount: 1 } : {}) }, select: { id: true } });
      await tx.messageIntake.update({ where: { id: intakeId }, data: { replyDraft: null, ...(m.status === "RECEIVED" ? { status: "ANSWERED" as const, reviewedById: actorId, reviewedAt: new Date() } : {}) } });
      await tx.auditEvent.create({ data: { actorId, action: "CUSTOMER_MESSAGE_ANSWERED", entityType: "MessageIntake", entityId: intakeId, afterData: { outboundMessageId: o.id, channel: m.channel } } });
      return o.id;
    }, TRANSACTION_OPTIONS);
    if (!portal) await attemptSend(id);
    return { ok: true, sent: portal || (await prisma.outboundMessage.findUnique({ where: { id }, select: { status: true } }))?.status === "SENT" };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: true, sent: true };
    throw error;
  }
}

/** When staff issue a quotation that began as a portal message, the customer is told in that conversation. */
export async function tellPortalQuotationReady(quotationId: string, actorId: string): Promise<void> {
  const m = await prisma.messageIntake.findFirst({ where: { channel: "PORTAL", linkedQuotationId: quotationId }, orderBy: { receivedAt: "desc" }, select: { id: true, customerId: true, status: true, linkedQuotation: { select: { quotationNumber: true, customerId: true, status: true } } } });
  if (!m?.customerId || m.linkedQuotation?.status !== "ISSUED" || m.linkedQuotation.customerId !== m.customerId) return;
  try {
    await prisma.outboundMessage.create({ data: { type: "STAFF_REPLY", channel: "PORTAL", status: "SENT", sentAt: new Date(), attemptCount: 1, idempotencyKey: `MSG-PORTAL-QUOTATION-${quotationId}`, customerId: m.customerId, bodyText: `Your quotation ${m.linkedQuotation.quotationNumber} is ready. Open it to see the prices, and accept or decline it there.`, triggeredById: actorId, inReplyToId: m.id, relatedQuotationId: quotationId } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  if (m.status === "RECEIVED") await prisma.messageIntake.update({ where: { id: m.id }, data: { status: "ANSWERED", reviewedById: actorId, reviewedAt: new Date() } });
}
