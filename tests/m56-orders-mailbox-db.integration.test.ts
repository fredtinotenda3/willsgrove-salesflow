import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";

/**
 * M56 -- the orders mailbox (Microsoft 365, read through Microsoft Graph) against a FAKE Graph: no Microsoft account is
 * contacted. Emails land in the Message inbox once each (however often they are seen), readable attachments are kept,
 * unreadable ones and inline signature images are listed instead, our own outgoing mail is skipped, forged webhook
 * notifications are ignored, and the subscription is created, kept and renewed on time.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M56M${Date.now().toString(36).toUpperCase()}`;
const tag = TAG.toLowerCase();
const PDF = readFileSync("tests/fixtures/po/tm-rusape-po.pdf");
const SECRET = "fake-client-state-secret-123456";

type Msg = { id: string; internetMessageId: string; from: string; subject: string; html: string; attachments: { name: string; type: string; bytes: Buffer; inline?: boolean; item?: boolean }[] };

function fakeGraph(messages: Msg[], subscriptions: { id: string; resource: string; notificationUrl: string; expirationDateTime: string }[] = []) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: typeof init.body === "string" ? init.body : undefined });
    if (url.includes("login.microsoftonline.com")) return json({ access_token: "fake-token", expires_in: 3600 });
    if (!String((init.headers as Record<string, string>)?.Authorization ?? "").startsWith("Bearer fake-token")) return json({ error: { code: "InvalidAuthenticationToken" } }, 401);
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    if (path.endsWith("/mailFolders/inbox/messages")) return json({ value: messages.map((m) => ({ id: m.id })) });
    const att = /\/messages\/([^/]+)\/attachments$/.exec(path);
    if (att) {
      const m = messages.find((x) => x.id === att[1])!;
      return json({ value: m.attachments.map((a, i) => ({ "@odata.type": a.item ? "#microsoft.graph.itemAttachment" : "#microsoft.graph.fileAttachment", id: `a${i}`, name: a.name, contentType: a.type, size: a.bytes.length, isInline: a.inline ?? false, contentBytes: a.item ? undefined : a.bytes.toString("base64") })) });
    }
    const one = /\/messages\/([^/]+)$/.exec(path);
    if (one) {
      const m = messages.find((x) => x.id === one[1]);
      if (!m) return json({ error: { code: "ErrorItemNotFound" } }, 404);
      return json({ id: m.id, internetMessageId: m.internetMessageId, subject: m.subject, receivedDateTime: "2026-12-25T07:30:00Z", hasAttachments: m.attachments.length > 0, from: { emailAddress: { address: m.from, name: "TM Rusape Orders" } }, body: { contentType: "html", content: m.html } });
    }
    if (path.endsWith("/subscriptions") && method === "GET") return json({ value: subscriptions });
    if (path.endsWith("/subscriptions") && method === "POST") return json({ id: "sub-new" }, 201);
    if (/\/subscriptions\/[^/]+$/.test(path) && method === "PATCH") return json({ id: "sub-1" });
    return json({ error: { code: "NotFound", message: path } }, 404);
  };
  return { fetchImpl, calls };
}

describe.skipIf(!RUN)("M56 orders mailbox (fake Microsoft Graph) on the database", () => {
  const cfg = { tenantId: "tenant", clientId: "client", clientSecret: "secret", mailbox: "orders@willsgrove.co.zw", webhookSecret: SECRET };
  const ids: string[] = [];
  const messages: Msg[] = [
    {
      id: `${TAG}AAA111`,
      internetMessageId: `<${tag}-1@tm.example>`,
      from: `${tag}@tm.example`,
      subject: "Purchase Order 162895",
      html: "<html><body><p>Good morning,</p><p>Please find our order attached.<br>Regards</p><style>p{}</style></body></html>",
      attachments: [
        { name: "PO 162895.pdf", type: "application/pdf", bytes: PDF },
        { name: "logo.png", type: "image/png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), inline: true },
        { name: "terms.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: Buffer.from("not really a docx") },
        { name: "forwarded.eml", type: "message/rfc822", bytes: Buffer.alloc(0), item: true },
      ],
    },
    { id: `${TAG}BBB222`, internetMessageId: `<${tag}-2@tm.example>`, from: `${tag}@tm.example`, subject: "Add to order", html: "<div>5 boxes tomatoes</div><div>2 bunch spinach</div>", attachments: [] },
    { id: `${TAG}CCC333`, internetMessageId: `<${tag}-3@willsgrove>`, from: "orders@willsgrove.co.zw", subject: "RE: Purchase Order 162895", html: "<p>Thanks, received.</p>", attachments: [] },
  ];

  beforeAll(async () => {
    const { resetGraphTokenCache } = await import("@/lib/channels/email/graph-mailbox");
    resetGraphTokenCache();
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const intakes = await prisma.messageIntake.findMany({ where: { externalMessageId: { in: messages.map((m) => `graph:${m.internetMessageId}`) } }, select: { id: true } });
    const intakeIds = [...new Set([...ids, ...intakes.map((i) => i.id)])];
    await prisma.notification.deleteMany({ where: { link: { in: intakeIds.map((id) => `/communications/inbox/${id}`) } } });
    await prisma.messageAttachment.deleteMany({ where: { messageIntakeId: { in: intakeIds } } });
    await prisma.messageIntake.deleteMany({ where: { id: { in: intakeIds } } });
  });

  it("records each email once in the Message inbox, keeping readable attachments and listing the rest", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { checkOrdersMailbox } = await import("@/lib/channels/email/graph-mailbox");
    const g = fakeGraph(messages);
    const first = await checkOrdersMailbox(cfg, { fetchImpl: g.fetchImpl, now: new Date("2026-12-25T08:00:00Z") });
    expect(first).toMatchObject({ seen: 3, recorded: 2, duplicates: 0, skipped: 1, failed: 0 });
    const again = await checkOrdersMailbox(cfg, { fetchImpl: g.fetchImpl });
    expect(again).toMatchObject({ seen: 3, recorded: 0, duplicates: 2, skipped: 1 });

    const po = await prisma.messageIntake.findUniqueOrThrow({ where: { externalMessageId: `graph:<${tag}-1@tm.example>` }, select: { id: true, channel: true, fromAddress: true, subject: true, bodyText: true, status: true, attachments: { select: { originalFileName: true, mimeType: true } } } });
    ids.push(po.id);
    expect(po).toMatchObject({ channel: "EMAIL", fromAddress: `${tag}@tm.example`, subject: "Purchase Order 162895", status: "RECEIVED" });
    expect(po.attachments).toEqual([{ originalFileName: "PO 162895.pdf", mimeType: "application/pdf" }]);
    expect(po.bodyText).toContain("Please find our order attached.");
    expect(po.bodyText).not.toContain("<p>");
    expect(po.bodyText).toContain("terms.docx (a file type SalesFlow cannot read)");
    expect(po.bodyText).toContain("forwarded.eml (not a file)");
    expect(po.bodyText).not.toContain("logo.png");

    const text = await prisma.messageIntake.findUniqueOrThrow({ where: { externalMessageId: `graph:<${tag}-2@tm.example>` }, select: { id: true, bodyText: true } });
    ids.push(text.id);
    expect(text.bodyText).toBe("5 boxes tomatoes\n2 bunch spinach");
    expect(await prisma.messageIntake.count({ where: { externalMessageId: `graph:<${tag}-3@willsgrove>` } })).toBe(0); // our own reply

    // The connector only reads: no PATCH, MOVE or DELETE ever reaches the mailbox.
    expect(g.calls.filter((c) => c.method !== "GET" && !c.url.includes("login.microsoftonline.com"))).toEqual([]);
  });

  it("the attached PO opens in New order with the same reader (12 lines)", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { getStorageDriver } = await import("@/lib/storage");
    const { analysePo } = await import("@/lib/po-parse/analyse");
    const att = await prisma.messageAttachment.findFirstOrThrow({ where: { messageIntakeId: ids[0] }, select: { storageKey: true, originalFileName: true } });
    const bytes = await getStorageDriver().get(att.storageKey);
    const r = await analysePo({ file: { buffer: bytes!, name: att.originalFileName, claimedMime: "application/pdf" } });
    expect(r.ok && r.output.lines.length).toBe(12);
  });

  it("webhook notifications are accepted only with our secret; ids are taken from genuine ones", async () => {
    const { messageIdsFromNotifications, isOurNotification } = await import("@/lib/channels/email/graph-mailbox");
    const payload = {
      value: [
        { clientState: SECRET, resourceData: { id: "AAMkAGI2THVSAAA=" } },
        { clientState: "wrong-secret-wrong-secret-xx", resourceData: { id: "AAMkFORGEDFORGED=" } },
        { resourceData: { id: "AAMkNOSTATEXXXX=" } },
        { clientState: SECRET, resourceData: { id: "../../etc/passwd" } },
        { clientState: SECRET, resourceData: { id: "AAMkAGI2THVSAAA=" } },
      ],
    };
    expect(messageIdsFromNotifications(payload, cfg)).toEqual(["AAMkAGI2THVSAAA="]);
    expect(messageIdsFromNotifications({ value: "nope" }, cfg)).toEqual([]);
    expect(isOurNotification(SECRET, { ...cfg, webhookSecret: null })).toBe(false);
  });

  it("the webhook route answers Graph's validation handshake and ignores forged batches", async () => {
    const { NextRequest } = await import("next/server");
    const env = process.env as Record<string, string | undefined>;
    Object.assign(env, { GRAPH_TENANT_ID: "tenant", GRAPH_CLIENT_ID: "client", GRAPH_CLIENT_SECRET: "secret", GRAPH_WEBHOOK_SECRET: SECRET });
    try {
      const { POST } = await import("@/app/api/channels/email/graph/route");
      const v = await POST(new NextRequest("https://salesflow.example.test/api/channels/email/graph?validationToken=Validation%3A%20abc", { method: "POST" }));
      expect(v.status).toBe(200);
      expect(await v.text()).toBe("Validation: abc");
      expect(v.headers.get("content-type")).toContain("text/plain");
      const forged = await POST(new NextRequest("https://salesflow.example.test/api/channels/email/graph", { method: "POST", body: JSON.stringify({ value: [{ clientState: "nope", resourceData: { id: "AAMkFORGEDFORGED=" } }] }) }));
      expect(forged.status).toBe(202);
      const bad = await POST(new NextRequest("https://salesflow.example.test/api/channels/email/graph", { method: "POST", body: "{not json" }));
      expect(bad.status).toBe(400);
    } finally {
      for (const k of ["GRAPH_TENANT_ID", "GRAPH_CLIENT_ID", "GRAPH_CLIENT_SECRET", "GRAPH_WEBHOOK_SECRET"]) delete env[k];
    }
  });

  it("the subscription is created when missing, kept while it has time, and renewed before it expires", async () => {
    const { ensureInboxSubscription } = await import("@/lib/channels/email/graph-mailbox");
    const url = "https://salesflow.example.test/api/channels/email/graph";
    const now = new Date("2026-12-25T08:00:00Z");
    const created = fakeGraph([]);
    expect(await ensureInboxSubscription(cfg, url, { now, fetchImpl: created.fetchImpl })).toMatchObject({ action: "created" });
    const post = created.calls.find((c) => c.method === "POST" && c.url.endsWith("/subscriptions"))!;
    expect(JSON.parse(post.body!)).toMatchObject({ changeType: "created", notificationUrl: url, resource: "users/orders@willsgrove.co.zw/mailFolders('inbox')/messages", clientState: SECRET });
    const resource = "users/orders@willsgrove.co.zw/mailFolders('inbox')/messages";
    const fresh = fakeGraph([], [{ id: "sub-1", resource, notificationUrl: url, expirationDateTime: "2026-12-27T08:00:00Z" }]);
    expect(await ensureInboxSubscription(cfg, url, { now, fetchImpl: fresh.fetchImpl })).toMatchObject({ action: "kept" });
    const old = fakeGraph([], [{ id: "sub-1", resource, notificationUrl: url, expirationDateTime: "2026-12-25T20:00:00Z" }]);
    expect(await ensureInboxSubscription(cfg, url, { now, fetchImpl: old.fetchImpl })).toMatchObject({ action: "renewed" });
    expect(old.calls.some((c) => c.method === "PATCH" && c.url.endsWith("/subscriptions/sub-1"))).toBe(true);
    await expect(ensureInboxSubscription({ ...cfg, webhookSecret: null }, url, { now, fetchImpl: fresh.fetchImpl })).rejects.toThrow(/GRAPH_WEBHOOK_SECRET/);
    await expect(ensureInboxSubscription(cfg, "http://insecure.example", { now, fetchImpl: fresh.fetchImpl })).rejects.toThrow(/https/);
  });

  it("a wrong Microsoft secret is reported plainly, not as an empty inbox", async () => {
    const { checkOrdersMailbox, resetGraphTokenCache } = await import("@/lib/channels/email/graph-mailbox");
    resetGraphTokenCache();
    const failing = async (url: string) => (url.includes("login.microsoftonline.com") ? new Response(JSON.stringify({ error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided." }), { status: 401 }) : new Response("{}", { status: 500 }));
    await expect(checkOrdersMailbox(cfg, { fetchImpl: failing })).rejects.toThrow(/Invalid client secret/);
    resetGraphTokenCache();
  });
});
