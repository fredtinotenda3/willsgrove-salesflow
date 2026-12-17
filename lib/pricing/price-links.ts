import "server-only";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { linkProblem, mirroredEntries, type LinkSide } from "@/lib/pricing/price-link-core";

/**
 * Milestone 23 -- "Same price as" links (see PriceLink in schema.prisma).
 *
 * A follower holds real copies of its leader's price entries. Every code path
 * that writes a selling price calls syncLinkedPrices() inside its own
 * transaction, so a leader and its followers can never be seen out of step,
 * and everything that reads prices (orders, quotations, reports, lost-sales
 * estimates) keeps reading PriceListEntry as it always has.
 */

type Fail = { ok: false; status: number; message: string };
const fail = (status: number, message: string): Fail => ({ ok: false, status, message });

export type LinkInfo = { productId: string; name: string; code: string };

/**
 * Re-copies leader prices onto their followers. `productIds` limits the work
 * to links where one of them is the leader or the follower; omit it to
 * re-sync every link on the list (after a bulk import or a reset).
 */
export async function syncLinkedPrices(tx: PrismaTransactionClient, priceListId: string, productIds?: readonly (string | null | undefined)[]): Promise<number> {
  const ids = productIds?.filter((x): x is string => typeof x === "string" && x.length > 0);
  if (ids && ids.length === 0) return 0;
  const links = await tx.priceLink.findMany({
    where: { priceListId, ...(ids ? { OR: [{ leaderProductId: { in: ids } }, { productId: { in: ids } }] } : {}) },
    select: { productId: true, leaderProductId: true, product: { select: { sapItemCode: true } } },
  });
  if (links.length === 0) return 0;
  const leaderIds = [...new Set(links.map((l) => l.leaderProductId))];
  const leaderEntries = await tx.priceListEntry.findMany({
    where: { priceListId, productId: { in: leaderIds } },
    orderBy: { validFrom: "asc" },
    select: { productId: true, unitPrice: true, validFrom: true, validTo: true },
  });
  // Remove whatever the followers held on this list (by product or by SAP code), then copy their leaders' entries.
  // Two queries for all followers together (M31: a price book can touch many links, and the database may be far away).
  await tx.priceListEntry.deleteMany({ where: { priceListId, OR: links.flatMap((link) => [{ productId: link.productId }, { sapItemCodeSnapshot: link.product.sapItemCode }]) } });
  const copies = links.flatMap((link) => mirroredEntries(leaderEntries.filter((e) => e.productId === link.leaderProductId), { priceListId, productId: link.productId, sapItemCode: link.product.sapItemCode }));
  if (copies.length > 0) await tx.priceListEntry.createMany({ data: copies });
  return links.length;
}

/** The product a follower follows on this list, or null. Used to refuse direct edits to a follower's price. */
export async function leaderOf(client: PrismaTransactionClient | typeof prisma, priceListId: string, productId: string | null | undefined): Promise<LinkInfo | null> {
  if (!productId) return null;
  const link = await client.priceLink.findUnique({ where: { priceListId_productId: { priceListId, productId } }, select: { leader: { select: { id: true, itemName: true, sapItemCode: true } } } });
  return link ? { productId: link.leader.id, name: link.leader.itemName, code: link.leader.sapItemCode } : null;
}

export const followerMessage = (productName: string, leader: LinkInfo) =>
  `${productName} has the same price as ${leader.name} (${leader.code}). Change the price of ${leader.name}, or remove the link first.`;

/** For listing: which shown products follow another, and how many follow each. */
export async function linksForProducts(priceListId: string, productIds: readonly string[]): Promise<{ follows: Map<string, LinkInfo>; followers: Map<string, number> }> {
  const follows = new Map<string, LinkInfo>();
  const followers = new Map<string, number>();
  if (productIds.length === 0) return { follows, followers };
  const [asFollower, asLeader] = await Promise.all([
    prisma.priceLink.findMany({ where: { priceListId, productId: { in: [...productIds] } }, select: { productId: true, leader: { select: { id: true, itemName: true, sapItemCode: true } } } }),
    prisma.priceLink.groupBy({ by: ["leaderProductId"], where: { priceListId, leaderProductId: { in: [...productIds] } }, _count: { _all: true } }),
  ]);
  for (const l of asFollower) follows.set(l.productId, { productId: l.leader.id, name: l.leader.itemName, code: l.leader.sapItemCode });
  for (const g of asLeader) followers.set(g.leaderProductId, g._count._all);
  return { follows, followers };
}

async function sideOf(tx: PrismaTransactionClient, priceListId: string, productId: string): Promise<(LinkSide & { code: string }) | null> {
  const p = await tx.product.findUnique({ where: { id: productId }, select: { id: true, itemName: true, sapItemCode: true, unitOfMeasure: true, status: true, isDemo: true } });
  if (!p) return null;
  const [follows, followers] = await Promise.all([leaderOf(tx, priceListId, p.id), tx.priceLink.count({ where: { priceListId, leaderProductId: p.id } })]);
  return { id: p.id, name: p.itemName, code: p.sapItemCode, unit: p.unitOfMeasure, active: p.status === "ACTIVE" && !p.isDemo, follows: follows?.name ?? null, followers };
}

/**
 * Makes `productId` sell at `leaderProductId`'s price on the list. The
 * follower's own price entries on this list are replaced by copies of the
 * leader's (the replaced prices are kept in the audit event).
 */
export async function linkPrice(input: { priceListId: string; productId: string; leaderProductId: string }, actorId: string): Promise<{ ok: true; copied: number } | Fail> {
  const list = await prisma.priceList.findUnique({ where: { id: input.priceListId }, select: { id: true, code: true, status: true } });
  if (!list) return fail(404, "Price list not found.");
  if (list.status !== "ACTIVE") return fail(409, "This price list is inactive.");
  return prisma.$transaction(async (tx) => {
    const [follower, leader] = await Promise.all([sideOf(tx, list.id, input.productId), sideOf(tx, list.id, input.leaderProductId)]);
    if (!follower || !leader) return fail(404, "Product not found.");
    // Re-linking an existing follower to a different leader is allowed: its current link does not count against it.
    const problem = linkProblem({ ...follower, follows: null }, leader);
    if (problem) return fail(409, problem);
    const replaced = await tx.priceListEntry.findMany({ where: { priceListId: list.id, OR: [{ productId: follower.id }, { sapItemCodeSnapshot: follower.code }] }, select: { unitPrice: true, validFrom: true, validTo: true } });
    const link = await tx.priceLink.upsert({
      where: { priceListId_productId: { priceListId: list.id, productId: follower.id } },
      update: { leaderProductId: leader.id, createdById: actorId },
      create: { priceListId: list.id, productId: follower.id, leaderProductId: leader.id, createdById: actorId },
      select: { id: true },
    });
    await syncLinkedPrices(tx, list.id, [follower.id]);
    const copied = await tx.priceListEntry.count({ where: { priceListId: list.id, productId: follower.id } });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "PRICE_LINK_SET",
        entityType: "PriceLink",
        entityId: link.id,
        beforeData: { follows: follower.follows, ownPrices: replaced.map((e) => ({ unitPrice: e.unitPrice.toString(), validFrom: e.validFrom.toISOString().slice(0, 10), validTo: e.validTo?.toISOString().slice(0, 10) ?? null })) },
        afterData: { priceListCode: list.code, product: follower.code, sameAs: leader.code, copiedPrices: copied },
      },
    });
    return { ok: true as const, copied };
  });
}

/** Removes the link. The product keeps the prices it holds now as its own, and from then on is priced separately. */
export async function unlinkPrice(input: { priceListId: string; productId: string }, actorId: string): Promise<{ ok: true } | Fail> {
  return prisma.$transaction(async (tx) => {
    const link = await tx.priceLink.findUnique({ where: { priceListId_productId: { priceListId: input.priceListId, productId: input.productId } }, select: { id: true, product: { select: { sapItemCode: true } }, leader: { select: { sapItemCode: true } }, priceList: { select: { code: true } } } });
    if (!link) return fail(404, "This product does not follow another price on this list.");
    await tx.priceLink.delete({ where: { id: link.id } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LINK_REMOVED", entityType: "PriceLink", entityId: link.id, beforeData: { priceListCode: link.priceList.code, product: link.product.sapItemCode, sameAs: link.leader.sapItemCode }, afterData: { keptOwnPrices: true } } });
    return { ok: true as const };
  });
}
