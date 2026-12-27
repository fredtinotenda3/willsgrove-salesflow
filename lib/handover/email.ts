import "server-only";
import { prisma } from "@/lib/prisma";
import { canUseLiveEmailAdapter } from "@/lib/channels/config";
import { getChannelAdapter } from "@/lib/channels/get-adapter";
import { getStorageDriver } from "@/lib/storage";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

type Input = { orderId: string; handoverId: string; recipients: string[]; note?: string; actor: { id: string; name: string } };
export type EmailHandoverResult = { ok: true } | { ok: false; status: number; message: string };

/**
 * Emails a stored invoicing file. Used by "Send to invoicing" and by the email button beside a saved file. With no live
 * email provider it says so, rather than pretending a message was sent.
 */
export async function emailHandover({ orderId, handoverId, recipients, note, actor }: Input): Promise<EmailHandoverResult> {
  if (!canUseLiveEmailAdapter()) {
    return { ok: false, status: 503, message: "Email delivery is not configured on this server. Download the file and send it yourself, or ask an administrator to configure the email provider." };
  }

  const handover = await prisma.orderHandover.findUnique({
    where: { id: handoverId },
    select: {
      orderId: true,
      includesCost: true,
      reference: true,
      storageKey: true,
      originalFileName: true,
      mimeType: true,
      fileSize: true,
      order: { select: { reference: true, customer: { select: { name: true } } } },
    },
  });

  if (!handover || handover.orderId !== orderId) {
    return { ok: false, status: 404, message: "Handover not found." };
  }
  if (handover.includesCost) {
    return { ok: false, status: 409, message: "This handover contains buying costs and is never emailed. Generate it without the Unit Cost column to email it." };
  }
  if (!handover.storageKey || !handover.originalFileName || !handover.mimeType) {
    return { ok: false, status: 404, message: "This handover has no file to email." };
  }
  if (handover.fileSize !== null && Number(handover.fileSize) > MAX_ATTACHMENT_BYTES) {
    return { ok: false, status: 413, message: "This file is too large to email. Download it instead." };
  }

  let bytes: Buffer | null;
  try {
    bytes = await getStorageDriver().get(handover.storageKey);
  } catch (error) {
    console.error("Handover email: storage read failed:", error);
    return { ok: false, status: 503, message: "The stored file could not be read." };
  }
  if (!bytes) {
    return { ok: false, status: 404, message: "The stored file could not be found." };
  }

  const subject = `SAP invoice handover ${handover.reference ?? ""} - ${handover.order.reference}`.replace(/\s+/g, " ").trim();
  const lines = [
    `Please find attached the SAP invoice handover for order ${handover.order.reference} (${handover.order.customer.name}).`,
    handover.reference ? `Handover reference: ${handover.reference}` : null,
    note ? `\nNote from ${actor.name}:\n${note}` : `\nSent by ${actor.name}.`,
  ].filter((line): line is string => line !== null);

  const result = await getChannelAdapter("EMAIL").send({
    to: recipients.join(","),
    subject,
    bodyText: lines.join("\n"),
    attachments: [{ name: handover.originalFileName, contentType: handover.mimeType.split(";")[0], content: bytes }],
  });

  if (!result.ok) {
    return { ok: false, status: 502, message: result.message };
  }

  await prisma.orderHandover
    .update({ where: { id: handoverId }, data: { emailedTo: recipients.join(", "), emailedAt: new Date() } })
    .catch((error: unknown) => console.error("Handover email: could not record the send:", error));
  await prisma.auditEvent
    .create({
      data: {
        actorId: actor.id,
        action: "ORDER_HANDOVER_EMAILED",
        entityType: "OrderHandover",
        entityId: handoverId,
        afterData: { orderId, recipients, providerMessageId: result.providerMessageId },
      },
    })
    .catch((error) => console.error("Handover email: audit write failed:", error));
  return { ok: true };
}
