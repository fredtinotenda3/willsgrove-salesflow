import { beforeEach, describe, expect, it, vi } from "vitest";

/** Milestone 72 -- the limiter over a stand-in table. The lock and real concurrency are in m72-hardening-db. */
type Row = { key: string; createdAt: Date };
const { rows, table } = vi.hoisted(() => {
  const rows: Row[] = [];
  const table = {
    findMany: async ({ where, take }: { where: { key: string; createdAt: { gte: Date } }; take: number }) => rows.filter((r) => r.key === where.key && r.createdAt >= where.createdAt.gte).sort((a, b) => +b.createdAt - +a.createdAt).slice(0, take),
    create: async ({ data }: { data: { key: string } }) => void rows.push({ key: data.key, createdAt: new Date() }),
    deleteMany: async ({ where }: { where: { key?: string } }) => {
      if (where.key) for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.key === where.key) rows.splice(i, 1);
    },
  };
  return { rows, table };
});
vi.mock("@/lib/prisma", () => ({ prisma: { portalAuthAttempt: table, $transaction: (fn: (tx: unknown) => unknown) => fn({ portalAuthAttempt: table, $executeRaw: async () => 0 }) } }));

import { clearLoginAttempts, LOGIN_RATE_LIMIT, takeAttempt, takeLoginAttempt } from "@/lib/auth/rate-limit";

describe("attempt limiter", () => {
  beforeEach(() => {
    rows.length = 0;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T08:00:00Z") });
    return () => void vi.useRealTimers();
  });

  it("allows up to the limit, then says how long to wait", async () => {
    for (let i = 0; i < 5; i++) expect((await takeAttempt("a", 5, 60_000)).allowed).toBe(true);
    expect(await takeAttempt("a", 5, 60_000)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect((await takeAttempt("b", 5, 60_000)).allowed).toBe(true);
  });
  it("frees up when the window has passed, and a refused try does not make the wait longer", async () => {
    for (let i = 0; i < 6; i++) await takeAttempt("a", 5, 60_000);
    vi.setSystemTime(new Date("2026-12-29T08:01:01Z"));
    expect((await takeAttempt("a", 5, 60_000)).allowed).toBe(true);
  });
  it("stops one person at one place, whatever the letter case, and starts again after a correct password", async () => {
    for (let i = 0; i < LOGIN_RATE_LIMIT.pair; i++) expect((await takeLoginAttempt("1.1.1.1", "A@x.zw")).allowed).toBe(true);
    expect((await takeLoginAttempt("1.1.1.1", "a@x.zw ")).allowed).toBe(false);
    expect((await takeLoginAttempt("1.1.1.1", "b@x.zw")).allowed).toBe(true);
    await clearLoginAttempts("1.1.1.1", "a@x.zw");
    expect((await takeLoginAttempt("1.1.1.1", "a@x.zw")).allowed).toBe(true);
  });
  it("stops one computer trying many people, and many computers trying one person", async () => {
    let allowed = 0;
    for (let i = 0; i < 80; i++) if ((await takeLoginAttempt("2.2.2.2", `u${i}@x.zw`)).allowed) allowed++;
    expect(allowed).toBe(LOGIN_RATE_LIMIT.ip);
    allowed = 0;
    for (let i = 0; i < 50; i++) if ((await takeLoginAttempt(`3.3.3.${i}`, "boss@x.zw")).allowed) allowed++;
    expect(allowed).toBe(LOGIN_RATE_LIMIT.email);
  });
});
