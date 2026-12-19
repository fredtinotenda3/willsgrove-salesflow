/**
 * Milestone 39 -- copy ONE order (with everything that hangs off it) from another database, usually a Neon backup
 * branch, into this database. Built to bring back an order that a restore rewound away, with the same id and
 * reference, its lines, status history, documents and the intake message it came from.
 *
 *   DRY RUN (default, changes nothing):
 *     set SOURCE_DATABASE_URL=<connection string of the backup branch>
 *     npm run db:copy-order-from-branch -- ORD-20261219-697EB6D5
 *   COPY:
 *     npm run db:copy-order-from-branch -- ORD-20261219-697EB6D5 --confirm
 *
 * What is copied, found from the database's own foreign keys (so new tables are covered without code changes):
 *  - the order row;
 *  - every row that points at the order, and every row that points at those (lines, history, documents and their
 *    extraction runs, approvals, picking, ...), all the way down;
 *  - any row those copied rows point at that the target does not have yet (for example the intake message, or a
 *    customer delivery place added the same morning), all the way up.
 * Rows that already exist in the target (same primary key) are left exactly as they are; nothing is updated or
 * deleted. Everything is inserted in one transaction: all or nothing.
 *
 * Refuses when: the order is not in the source; an order with that reference already exists in the target; source
 * and target are the same database; a foreign key spans several columns (not used in this schema, reported if seen).
 * Files in storage (R2) were never deleted, so copied documents open again.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const args = process.argv.slice(2);
const confirm = args.includes("--confirm");
const reference = args.find((a) => !a.startsWith("--"))?.trim().toUpperCase();
if (!reference || !/^ORD-\d{8}-[0-9A-F]{8}$/.test(reference)) {
  console.error("Usage: npm run db:copy-order-from-branch -- ORD-20261219-697EB6D5 [--confirm]   (SOURCE_DATABASE_URL = the backup branch)");
  process.exit(1);
}
const sourceUrl = process.env.SOURCE_DATABASE_URL;
const targetUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!sourceUrl) {
  console.error("Set SOURCE_DATABASE_URL to the connection string of the branch that still has the order (Neon > Connect > choose that branch).");
  process.exit(1);
}
if (!targetUrl) {
  console.error("Set DATABASE_URL (or DIRECT_URL) to the database to copy into.");
  process.exit(1);
}
const host = (u: string) => {
  const url = new URL(u);
  return `${url.host}${url.pathname}`;
};
if (host(sourceUrl) === host(targetUrl)) {
  console.error(`Source and target are the same database (${host(targetUrl)}). SOURCE_DATABASE_URL must be the backup branch.`);
  process.exit(1);
}

const source = new PrismaClient({ datasources: { db: { url: sourceUrl } } });
const target = new PrismaClient({ datasources: { db: { url: targetUrl } } });

type Fk = { child: string; childCol: string; parent: string; parentCol: string };
type Row = Record<string, unknown>;
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function foreignKeys(db: PrismaClient): Promise<Fk[]> {
  const rows = await db.$queryRawUnsafe<{ child: string; child_cols: string[]; parent: string; parent_cols: string[] }[]>(`
    select cl.relname::text as child, pl.relname::text as parent,
           array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i) as child_cols,
           array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i) as parent_cols
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_class pl on pl.oid = c.confrelid
    join pg_namespace ns on ns.oid = cl.relnamespace
    where c.contype = 'f' and ns.nspname = current_schema()`);
  const multi = rows.filter((r) => r.child_cols.length !== 1);
  if (multi.length > 0) throw new Error(`Multi-column foreign keys are not supported: ${multi.map((m) => `${m.child} -> ${m.parent}`).join(", ")}`);
  return rows.map((r) => ({ child: r.child, childCol: r.child_cols[0], parent: r.parent, parentCol: r.parent_cols[0] }));
}

async function primaryKey(db: PrismaClient, table: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<{ col: string }[]>(
    `select a.attname::text as col from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = $1::regclass and i.indisprimary`,
    `${q(table)}`
  );
  if (rows.length !== 1) throw new Error(`Table ${table} has no single-column primary key.`);
  return rows[0].col;
}

async function fetchRows(db: PrismaClient, table: string, col: string, values: string[]): Promise<Row[]> {
  if (values.length === 0) return [];
  const rows = await db.$queryRawUnsafe<{ r: Row }[]>(`select row_to_json(t) as r from ${q(table)} t where t.${q(col)}::text = any($1::text[])`, values);
  return rows.map((x) => x.r);
}

async function main() {
  const fks = await foreignKeys(target);
  const pkCache = new Map<string, string>();
  const pk = async (table: string) => {
    if (!pkCache.has(table)) pkCache.set(table, await primaryKey(target, table));
    return pkCache.get(table)!;
  };

  const [order] = await fetchRows(source, "CustomerOrder", "reference", [reference!]);
  if (!order) {
    console.error(`${reference} is not in the source database (${host(sourceUrl!)}). Is SOURCE_DATABASE_URL the right branch?`);
    process.exit(1);
  }
  const existing = await fetchRows(target, "CustomerOrder", "reference", [reference!]);
  if (existing.length > 0) {
    console.error(`${reference} already exists in the target database. Nothing copied.`);
    process.exit(1);
  }

  // table -> pk -> row; everything we plan to insert
  const plan = new Map<string, Map<string, Row>>();
  const add = async (table: string, rows: Row[]) => {
    const key = await pk(table);
    const added: Row[] = [];
    const bucket = plan.get(table) ?? new Map<string, Row>();
    plan.set(table, bucket);
    for (const row of rows) {
      const id = String(row[key]);
      if (!bucket.has(id)) {
        bucket.set(id, row);
        added.push(row);
      }
    }
    return added;
  };

  // 1. Down: the order and everything that points at it, recursively.
  let frontier: { table: string; rows: Row[] }[] = [{ table: "CustomerOrder", rows: await add("CustomerOrder", [order]) }];
  while (frontier.length > 0) {
    const next: { table: string; rows: Row[] }[] = [];
    for (const { table, rows } of frontier) {
      for (const fk of fks.filter((f) => f.parent === table)) {
        const values = [...new Set(rows.map((r) => r[fk.parentCol]).filter((v) => v !== null && v !== undefined).map(String))];
        const children = await fetchRows(source, fk.child, fk.childCol, values);
        const added = await add(fk.child, children);
        if (added.length > 0) next.push({ table: fk.child, rows: added });
      }
    }
    frontier = next;
  }

  // 2. Up: anything a planned row points at that the target does not have, recursively.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [table, bucket] of [...plan.entries()]) {
      for (const fk of fks.filter((f) => f.child === table)) {
        const wanted = [...new Set([...bucket.values()].map((r) => r[fk.childCol]).filter((v) => v !== null && v !== undefined).map(String))];
        if (wanted.length === 0) continue;
        const planned = plan.get(fk.parent);
        const parentKey = await pk(fk.parent);
        const notPlanned = wanted.filter((v) => !(fk.parentCol === parentKey && planned?.has(v)));
        if (notPlanned.length === 0) continue;
        const inTarget = new Set((await fetchRows(target, fk.parent, fk.parentCol, notPlanned)).map((r) => String(r[fk.parentCol])));
        const missing = notPlanned.filter((v) => !inTarget.has(v));
        if (missing.length === 0) continue;
        const fromSource = await fetchRows(source, fk.parent, fk.parentCol, missing);
        const absent = missing.filter((v) => !fromSource.some((r) => String(r[fk.parentCol]) === v));
        if (absent.length > 0) throw new Error(`${table}.${fk.childCol} points at ${fk.parent} ${absent.join(", ")}, which is in neither database.`);
        if ((await add(fk.parent, fromSource)).length > 0) changed = true;
      }
    }
  }

  // 3. Drop rows the target already has (same primary key): they are kept as they are, never overwritten.
  for (const [table, bucket] of plan) {
    const key = await pk(table);
    const present = await fetchRows(target, table, key, [...bucket.keys()]);
    for (const row of present) bucket.delete(String(row[key]));
    if (bucket.size === 0) plan.delete(table);
  }

  console.log(`Source: ${host(sourceUrl!)}`);
  console.log(`Target: ${host(targetUrl!)}`);
  console.log(`Order:  ${reference}  status ${String(order.status)}  customer PO ${String(order.customerPoReference ?? "-")}`);
  console.log("Rows to copy:");
  for (const [table, bucket] of [...plan.entries()].sort((a, b) => a[0].localeCompare(b[0]))) console.log(`  ${table.padEnd(32)} ${bucket.size}`);

  if (!confirm) {
    console.log("\nDRY RUN -- nothing was changed. Re-run with --confirm to copy.");
    return;
  }

  // 4. Insert parents before children: repeat passes, inserting rows whose planned parents are already in.
  const total = [...plan.values()].reduce((n, b) => n + b.size, 0);
  await target.$transaction(
    async (tx) => {
      const done = new Set<string>();
      const isDone = (table: string, id: string) => done.has(`${table}:${id}`);
      let remaining = total;
      while (remaining > 0) {
        let progressed = false;
        for (const [table, bucket] of plan) {
          const key = await pk(table);
          for (const [id, row] of bucket) {
            if (isDone(table, id)) continue;
            const blocked = fks.some((fk) => {
              if (fk.child !== table) return false;
              const v = row[fk.childCol];
              if (v === null || v === undefined) return false;
              if (fk.parent === table && String(v) === id) return false;
              const parentBucket = plan.get(fk.parent);
              return Boolean(parentBucket?.has(String(v))) && !isDone(fk.parent, String(v));
            });
            if (blocked) continue;
            await tx.$executeRawUnsafe(`insert into ${q(table)} select * from json_populate_record(null::${q(table)}, $1::json) on conflict (${q(key)}) do nothing`, JSON.stringify(row));
            done.add(`${table}:${id}`);
            remaining -= 1;
            progressed = true;
          }
        }
        if (!progressed) throw new Error("Could not order the inserts (a loop of references). Nothing was copied.");
      }
      await tx.auditEvent.create({
        data: {
          action: "ORDER_COPIED_FROM_BACKUP",
          entityType: "CustomerOrder",
          entityId: String(order.id),
          afterData: { reference, source: host(sourceUrl!), rows: Object.fromEntries([...plan.entries()].map(([t, b]) => [t, b.size])) },
        },
      });
    },
    { timeout: 120_000, maxWait: 15_000 }
  );
  console.log(`\nCOPIED: ${reference} with ${total} row(s).`);
}

main()
  .catch((error) => {
    console.error("\nFailed -- nothing was copied (the transaction was rolled back):\n", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await source.$disconnect();
    await target.$disconnect();
  });
