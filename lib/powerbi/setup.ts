import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ROLES, SCHEMA, STORE, VIEWS, buildStatements, grantStatements, limitStatements, type Audience } from "./views";

/** Milestone 98 -- builds what Power BI reads, and its logins. Used by scripts/powerbi.ts only; no page reaches this. */
const AUDIENCES = Object.keys(ROLES) as Audience[];
const TIME = { timeout: 120_000, maxWait: 20_000 };
type Run = { $executeRawUnsafe: (sql: string) => Promise<number>; $queryRawUnsafe: <T>(sql: string) => Promise<T> };
const all = async (tx: Run, statements: readonly string[]) => { for (const s of statements) await tx.$executeRawUnsafe(s); };

const existing = async (tx: Run): Promise<Audience[]> => {
  const rows = await tx.$queryRawUnsafe<{ rolname: string }[]>(`SELECT rolname::text AS rolname FROM pg_roles WHERE rolname IN (${Object.values(ROLES).map((r) => `'${r}'`).join(",")})`);
  return AUDIENCES.filter((a) => rows.some((r) => r.rolname === ROLES[a]));
};

/**
 * What a login could do beyond its views. It must be nothing: the caller stops, and the transaction undoes the change.
 * Asks the database itself, so a right given by hand or through another role is found too.
 */
async function tooMuch(tx: Run, audience: Audience): Promise<string[]> {
  const role = ROLES[audience];
  const own = VIEWS.filter((v) => audience === "managers" || v.audience === "staff").map((v) => `'${v.name}'`).join(",");
  const rows = await tx.$queryRawUnsafe<{ what: string }[]>(`
    SELECT 'can use ' || n.nspname || '.' || c.relname AS what FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
        AND has_schema_privilege('${role}', n.oid, 'USAGE') AND NOT (n.nspname = '${SCHEMA}' AND c.relname IN (${own}))
        AND (has_table_privilege('${role}', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege('${role}', c.oid, 'SELECT,INSERT,UPDATE'))
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
    UNION ALL SELECT 'can change ' || v.relname FROM pg_class v JOIN pg_namespace n ON n.oid = v.relnamespace WHERE n.nspname = '${SCHEMA}' AND has_table_privilege('${role}', v.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
    UNION ALL SELECT 'can create in ' || n.nspname FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND has_schema_privilege('${role}', n.oid, 'CREATE')
    UNION ALL SELECT 'is a member of ' || g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = '${role}'
    UNION ALL SELECT 'has administrator rights' FROM pg_roles r WHERE r.rolname = '${role}' AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication)`);
  return rows.map((r) => r.what);
}

async function allow(tx: Run, audience: Audience) {
  await all(tx, [...limitStatements(ROLES[audience]), ...grantStatements(audience)]);
  const wrong = await tooMuch(tx, audience);
  if (wrong.length > 0) throw new Error(`The login ${ROLES[audience]} could do more than read its views: ${wrong.slice(0, 5).join("; ")}. Nothing was changed.`);
}

/** Creates or replaces the views. Existing logins keep their password and their rights. One transaction: all or nothing. */
export async function buildPowerBi(): Promise<{ views: number; logins: Audience[] }> {
  return prisma.$transaction(async (tx) => {
    await all(tx, buildStatements());
    const logins = await existing(tx);
    for (const a of logins) await allow(tx, a);
    return { views: VIEWS.length, logins };
  }, TIME);
}

/** Creates the login, or gives the existing one a new password. The password is returned once and stored nowhere. */
export async function setLogin(audience: Audience): Promise<{ user: string; password: string; created: boolean }> {
  const user = ROLES[audience];
  // Letters, digits, - and _ only: nothing to escape here or in Power BI. 192 random bits.
  const password = randomBytes(24).toString("base64url");
  const created = await prisma.$transaction(async (tx) => {
    const isNew = !(await existing(tx)).includes(audience);
    await all(tx, [`${isNew ? "CREATE" : "ALTER"} ROLE ${user} LOGIN PASSWORD '${password}'`]);
    await allow(tx, audience);
    return isNew;
  }, TIME);
  return { user, password, created };
}

export async function removeLogin(audience: Audience): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    if (!(await existing(tx)).includes(audience)) return false;
    const role = ROLES[audience];
    const [schema] = await tx.$queryRawUnsafe<{ there: boolean }[]>(`SELECT to_regnamespace('${SCHEMA}') IS NOT NULL AS there`);
    await all(tx, [...(schema?.there ? [`REVOKE ALL ON ALL TABLES IN SCHEMA ${SCHEMA} FROM ${role}`, `REVOKE ALL ON SCHEMA ${SCHEMA} FROM ${role}`] : [])]);
    // The server keeps a login that another of its databases still mentions. Closed and without a password is as good as gone.
    const [other] = await tx.$queryRawUnsafe<{ mentions: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM pg_shdepend d WHERE d.refobjid = '${role}'::regrole AND d.dbid <> (SELECT oid FROM pg_database WHERE datname = current_database())) AS mentions`);
    await all(tx, [other?.mentions ? `ALTER ROLE ${role} NOLOGIN PASSWORD NULL` : `DROP ROLE ${role}`]);
    return true;
  }, TIME);
}

/** Takes the views and the stored results away; the records are not touched. Needed before a change to a column a view reads. */
export async function dropPowerBi(): Promise<void> {
  await prisma.$transaction((tx) => all(tx, [`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`, `DROP SCHEMA IF EXISTS ${STORE} CASCADE`]), TIME);
}
