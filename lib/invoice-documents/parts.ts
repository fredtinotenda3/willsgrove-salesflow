import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getStorageDriver } from "@/lib/storage";
import { UPLOAD_PART_BYTES, MAX_UPLOAD_PARTS } from "./upload-limits";

/**
 * Milestone 59 -- the hosting platform refuses a request body above 4.5 MB, and a route's invoices printed to one PDF
 * are often larger. The browser sends such a file in parts; each is stored under a server-made key and returned as a
 * token signed for that user, so a client can only ever assemble parts it uploaded itself. Parts are deleted once
 * assembled.
 */
function sign(userId: string, storageKey: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set.");
  return createHmac("sha256", secret).update(`invoice-part:${userId}:${storageKey}`).digest("base64url");
}

export async function storeUploadPart(userId: string, bytes: Buffer): Promise<string> {
  const stored = await getStorageDriver().put(bytes, "part");
  return `${stored.storageKey}:${sign(userId, stored.storageKey)}`;
}

/** The whole file, or null when a token is not this user's, a part is gone, or the total is too large. */
export async function assembleUploadParts(userId: string, tokens: readonly string[], maxBytes: number): Promise<Buffer | null> {
  if (tokens.length === 0 || tokens.length > MAX_UPLOAD_PARTS) return null;
  const keys: string[] = [];
  for (const token of tokens) {
    const at = token.lastIndexOf(":");
    const key = token.slice(0, at);
    const given = Buffer.from(token.slice(at + 1));
    const expected = Buffer.from(sign(userId, key));
    if (at <= 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    keys.push(key);
  }
  const driver = getStorageDriver();
  const chunks: Buffer[] = [];
  let size = 0;
  for (const key of keys) {
    const chunk = await driver.get(key);
    if (!chunk || chunk.length > UPLOAD_PART_BYTES) return null;
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  await Promise.all(keys.map((key) => driver.delete(key).catch((error) => console.error("Deleting an upload part failed:", error))));
  return Buffer.concat(chunks);
}
