import { OPEN_CLAIM_STATUSES } from "@/lib/metrics/definitions";

/**
 * Milestone 98 -- what Power BI may read, and nothing else. Pure text: scripts/powerbi.ts puts it in the database.
 *
 * Schema "reporting" holds views only. Simple facts are read live from the records; a result that takes the app's own
 * calculation (contribution) is stored by the app in "reporting_store" and shown as it is, so Power BI never works it out
 * a second time. Two audiences, as in the app: everybody's figures, and those for people who may see costs. No e-mail,
 * phone, tax number, address, free text, price-book cost or password is in any view.
 *
 * Every rule here is a rule of the app written in SQL. lib/powerbi/check.ts compares the two; a database test does too.
 */
export const SCHEMA = "reporting";
export const STORE = "reporting_store";
export type Audience = "staff" | "managers";
export const ROLES: Record<Audience, string> = { staff: "salesflow_powerbi_staff", managers: "salesflow_powerbi_managers" };
export type View = { name: string; audience: Audience; about: string; sql: string };

const HARARE = (at: string) => `(${at} AT TIME ZONE 'Africa/Harare')::date`;
/** lib/metrics/order-day.ts: the order date, or the Harare day it was entered. */
const ORDER_DAY = `COALESCE(o."orderDate", ${HARARE('o."createdAt"')})`;
/** ACCEPTED_ORDER: real demand, accepted, not cancelled. */
const ACCEPTED = `o."isDemo" = false AND o."source"::text <> 'SAP_INVOICE' AND o."status"::text NOT IN ('DRAFT','AWAITING_ACCEPTANCE','CANCELLED','REJECTED')`;
const PRICE = `COALESCE(l."approvedUnitPrice", l."customerUnitPrice")`;
const UNIT = (column: string) => `UPPER(TRIM(${column}))`;
const OPEN_CLAIM = `(${OPEN_CLAIM_STATUSES.map((s) => `'${s}'`).join(",")})`;
/** A claim on an invoice has the currency of that invoice, even when it names none; only then is it not guessed. */
const CLAIM_CURRENCY = `CASE WHEN c."sapInvoiceId" IS NOT NULL THEN i."currencyCode" ELSE o."currency" END`;

/** One row per SAP invoice with its basis, by the rules of classifyInvoice (lib/invoiced-revenue/core.ts). */
const INVOICE_BASIS = `
  SELECT i.*,
    CASE WHEN i."source"::text = 'SALESFLOW_RECORD' THEN 'RECORDED' WHEN i.net IS NULL THEN 'UNCONFIRMED' ELSE 'ACTUAL' END AS basis,
    (i."source"::text <> 'SALESFLOW_RECORD' AND i.net IS NOT NULL AND i.lines_known AND (i."source"::text = 'DOCUMENT_UPLOAD'
      OR (i."subtotal" IS NOT NULL AND ABS(i.lines_sum - i."subtotal") <= i.allowance) OR ABS(i.lines_sum - i.net) <= i.allowance)) AS line_net_known
  FROM (
    SELECT s.*, t.lines_known, t.lines_sum, 0.01 + 0.005 * t.n AS allowance,
      CASE WHEN s."total" IS NOT NULL AND s."taxTotal" IS NOT NULL THEN s."total" - s."taxTotal"
           WHEN s."total" IS NOT NULL AND s."taxTotal" IS NULL AND s."subtotal" IS NOT NULL AND ABS(s."subtotal" - s."total") <= 0.01 AND t.lines_known AND ABS(t.lines_sum - s."total") <= 0.01 + 0.005 * t.n THEN s."total" END AS net
    FROM "SapInvoice" s
    CROSS JOIN LATERAL (SELECT COUNT(*) AS n, COUNT(*) > 0 AND BOOL_AND(COALESCE(x."netAmount", x."lineTotal") IS NOT NULL) AS lines_known, SUM(COALESCE(x."netAmount", x."lineTotal")) AS lines_sum FROM "SapInvoiceLine" x WHERE x."sapInvoiceId" = s."id") t
    WHERE s."isDemo" = false AND s."isCancelledOrReversed" = false
  ) i`;

export const VIEWS: View[] = [
  {
    name: "calendar", audience: "staff", about: "One row per day, for time charts. Join every *_day column to day.",
    sql: `SELECT d::date AS day, EXTRACT(YEAR FROM d)::int AS year, EXTRACT(MONTH FROM d)::int AS month_number, TO_CHAR(d, 'FMMonth') AS month_name, DATE_TRUNC('month', d)::date AS month_start, DATE_TRUNC('week', d)::date AS week_start, EXTRACT(ISODOW FROM d)::int AS weekday_number, TO_CHAR(d, 'FMDay') AS weekday
      FROM GENERATE_SERIES(timestamp '2025-01-01', DATE_TRUNC('year', NOW() AT TIME ZONE 'Africa/Harare') + interval '2 years - 1 day', interval '1 day') d`,
  },
  {
    name: "customers", audience: "staff", about: "One row per customer or branch. No contact details.",
    sql: `SELECT c."id" AS customer_id, c."name" AS customer, c."sapCustomerCode" AS sap_code, c."category" AS category, c."currencyCode" AS currency, c."status"::text AS status FROM "Customer" c WHERE c."isDemo" = false`,
  },
  {
    name: "products", audience: "staff", about: "One row per SAP product.",
    sql: `SELECT p."id" AS product_id, p."sapItemCode" AS sap_code, p."itemName" AS product, p."category" AS category, p."unitOfMeasure" AS unit, p."status"::text AS status FROM "Product" p WHERE p."isDemo" = false`,
  },
  {
    name: "orders", audience: "staff", about: "Accepted customer orders, by order date. An order is not revenue.",
    sql: `SELECT o."id" AS order_id, o."reference" AS reference, o."customerPoReference" AS po_number, o."customerId" AS customer_id, ${ORDER_DAY} AS order_day, o."requestedDeliveryDate" AS requested_day, o."currency" AS currency, o."source"::text AS received_by, o."comparedAt" IS NOT NULL AS compared, ${HARARE('o."comparedAt"')} AS compared_day
      FROM "CustomerOrder" o WHERE ${ACCEPTED}`,
  },
  {
    name: "order_lines", audience: "staff", about: "Lines of those orders: ordered, invoiced for it, and not supplied (an estimate at order price). Values before VAT, in the currency of the order.",
    sql: `SELECT l."id" AS order_line_id, l."orderId" AS order_id, l."productId" AS product_id, COALESCE(p."itemName", l."originalProductDescription") AS product, ${UNIT('l."requestedUnitCode"')} AS unit,
        l."requestedQuantity" AS ordered_quantity, ${PRICE} AS order_price, l."requestedQuantity" * ${PRICE} AS ordered_value,
        o."comparedAt" IS NOT NULL AS compared,
        CASE WHEN o."comparedAt" IS NOT NULL THEN COALESCE(s.quantity, 0) END AS not_supplied_quantity,
        CASE WHEN o."comparedAt" IS NOT NULL THEN CASE WHEN s.unpriced THEN NULL ELSE COALESCE(s.value, 0) END END AS not_supplied_value,
        COALESCE(m.value, 0) AS invoiced_value
      FROM "OrderLine" l JOIN "CustomerOrder" o ON o."id" = l."orderId" LEFT JOIN "Product" p ON p."id" = l."productId"
      LEFT JOIN LATERAL (SELECT SUM(d."confirmedLostQuantity") AS quantity, SUM(d."confirmedLostQuantity" * COALESCE(d."estimatedUnitPrice", ${PRICE})) AS value, COALESCE(BOOL_OR(COALESCE(d."estimatedUnitPrice", ${PRICE}) IS NULL), false) AS unpriced FROM "UnfulfilledDemand" d WHERE d."orderLineId" = l."id" AND d."isDemo" = false AND d."status"::text <> 'SUPERSEDED' AND d."confirmedLostQuantity" > 0) s ON true
      LEFT JOIN LATERAL (SELECT SUM(COALESCE(x."netAmount", x."lineTotal")) AS value FROM "SapInvoiceLine" x JOIN "SapInvoice" i ON i."id" = x."sapInvoiceId" WHERE x."matchedOrderLineId" = l."id" AND i."isDemo" = false AND i."isCancelledOrReversed" = false AND (i."currencyCode" = o."currency" OR i."currencyCode" IS NULL)) m ON true
      WHERE ${ACCEPTED}`,
  },
  {
    name: "orders_waiting", audience: "staff", about: "Every order waiting now and its step, as on the Orders page. A position, not a period.",
    sql: `SELECT w.order_id, w.reference, w.customer_id, w.step, ${HARARE("w.since")} AS waiting_since_day, EXTRACT(EPOCH FROM NOW() - w.since) / 86400 AS days_waiting, w.currency, w.value FROM (
        SELECT o."id" AS order_id, o."reference" AS reference, o."customerId" AS customer_id, o."currency" AS currency, v.value, d.departed,
          CASE WHEN d.left_here THEN 'Out for delivery' WHEN o."comparedAt" IS NOT NULL THEN 'Ready to dispatch' WHEN o."status"::text = 'READY_TO_INVOICE' OR i.live THEN 'To compare' ELSE 'Received' END AS step,
          COALESCE(CASE WHEN d.left_here THEN d.departed WHEN o."comparedAt" IS NOT NULL THEN o."comparedAt" WHEN o."status"::text = 'READY_TO_INVOICE' OR i.live THEN o."sentToInvoicingAt" ELSE o."acceptedAt" END, o."createdAt") AS since
        FROM "CustomerOrder" o
        CROSS JOIN LATERAL (SELECT COALESCE(BOOL_OR(r."status"::text IN ('DEPARTED','DELIVERED')), false) AS left_here, COALESCE(BOOL_OR(r."status"::text = 'DELIVERED'), false) AS some_delivered, COALESCE(BOOL_OR(r."status"::text IN ('PLANNED','DEPARTED')), false) AS some_open, MIN(r."departedAt") FILTER (WHERE r."status"::text = 'DEPARTED') AS departed FROM "DispatchRecord" r WHERE r."orderId" = o."id") d
        CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM "SapInvoice" s WHERE s."assignedOrderId" = o."id" AND s."isCancelledOrReversed" = false) OR EXISTS (SELECT 1 FROM "SapInvoiceLine" x JOIN "SapInvoice" s ON s."id" = x."sapInvoiceId" WHERE x."matchedOrderId" = o."id" AND s."isCancelledOrReversed" = false) AS live) i
        CROSS JOIN LATERAL (SELECT CASE WHEN BOOL_AND(${PRICE} IS NOT NULL) THEN SUM(l."requestedQuantity" * ${PRICE}) END AS value FROM "OrderLine" l WHERE l."orderId" = o."id") v
        WHERE o."isDemo" = false AND o."status"::text NOT IN ('DRAFT','AWAITING_ACCEPTANCE','CANCELLED','REJECTED')
          AND NOT (o."status"::text = 'READY_TO_INVOICE' AND d.some_delivered AND NOT d.some_open)) w`,
  },
  {
    name: "sap_invoices", audience: "staff", about: "SAP invoices by invoice date. Only basis ACTUAL has a net value that SAP's own figures prove; add up nothing else.",
    sql: `SELECT i."id" AS invoice_id, i."sapDocNum" AS invoice_number, i."invoiceDate" AS invoice_day, i."matchedCustomerId" AS customer_id, i."assignedOrderId" AS order_id, UPPER(TRIM(i."currencyCode")) AS currency, i.basis,
        CASE WHEN i.basis = 'ACTUAL' THEN i.net END AS net_value, CASE WHEN i.basis = 'ACTUAL' THEN COALESCE(i."taxTotal", 0) END AS vat, CASE WHEN i.basis = 'ACTUAL' THEN i."total" END AS value_with_vat
      FROM (${INVOICE_BASIS}) i`,
  },
  {
    name: "sap_invoice_lines", audience: "staff", about: "Lines of the invoices whose line values are proven net of VAT.",
    sql: `SELECT x."id" AS invoice_line_id, x."sapInvoiceId" AS invoice_id, x."matchedOrderLineId" AS order_line_id, l."productId" AS product_id, x."sapItemCode" AS sap_code, x."sapItemDescription" AS product, ${UNIT('x."unitOfMeasure"')} AS unit, x."quantityInvoiced" AS quantity, COALESCE(x."netAmount", x."lineTotal") AS net_value
      FROM (${INVOICE_BASIS}) i JOIN "SapInvoiceLine" x ON x."sapInvoiceId" = i."id" LEFT JOIN "OrderLine" l ON l."id" = x."matchedOrderLineId" WHERE i.basis = 'ACTUAL' AND i.line_net_known`,
  },
  {
    name: "claims", audience: "staff", about: "Customer claims by the day raised. Claimed is in dispute; only credited is money given back.",
    sql: `SELECT c."id" AS claim_id, c."claimReference" AS reference, c."customerId" AS customer_id, c."sapInvoiceId" AS invoice_id, c."orderId" AS order_id, c."claimDate" AS claim_day, ${CLAIM_CURRENCY} AS currency, c."status"::text AS status, c."status"::text IN ${OPEN_CLAIM} AS is_open, ${HARARE('c."resolvedAt"')} AS resolved_day,
        v.claimed AS claimed_value, v.unpriced AS lines_without_price, COALESCE(a."approvedCreditAmount", 0) AS approved_value, COALESCE(n.credited, 0) AS credited_value
      FROM "InvoiceClaim" c LEFT JOIN "SapInvoice" i ON i."id" = c."sapInvoiceId" LEFT JOIN "CustomerOrder" o ON o."id" = c."orderId"
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(y.v), 0) AS claimed, COUNT(*) FILTER (WHERE y.v IS NULL AND y.id IS NOT NULL) AS unpriced FROM (SELECT x."id" AS id, CASE WHEN x."disputeType"::text = 'AMOUNT_ONLY' THEN x."disputedAmount" ELSE ROUND(x."rejectedQuantity" * CASE WHEN x."sapInvoiceLineId" IS NOT NULL THEN z."unitPrice" ELSE ${PRICE} END, 4) END AS v FROM "InvoiceClaimLine" x LEFT JOIN "SapInvoiceLine" z ON z."id" = x."sapInvoiceLineId" LEFT JOIN "OrderLine" l ON l."id" = x."orderLineId" WHERE x."claimId" = c."id") y) v
      LEFT JOIN LATERAL (SELECT r."approvedCreditAmount" FROM "ClaimResolution" r WHERE r."claimId" = c."id" AND r."approvedById" IS NOT NULL AND r."rejectedById" IS NULL ORDER BY r."approvedAt" DESC, r."recordedAt" DESC LIMIT 1) a ON true
      LEFT JOIN LATERAL (SELECT SUM(t."amount") AS credited FROM "CreditNote" t WHERE t."claimId" = c."id" AND t."isDemo" = false AND (t."currencyCode" IS NULL OR t."currencyCode" = ${CLAIM_CURRENCY})) n ON true
      WHERE c."isDemo" = false`,
  },
  {
    name: "credit_notes", audience: "staff", about: "SAP credit notes, linked to a claim or not.",
    sql: `SELECT t."id" AS credit_note_id, t."sapCreditNoteDocNum" AS credit_note_number, COALESCE(t."creditNoteDate", ${HARARE('t."recordedAt"')}) AS credit_note_day, t."claimId" AS claim_id, t."sapInvoiceId" AS invoice_id, COALESCE(c."customerId", i."matchedCustomerId") AS customer_id, COALESCE(t."currencyCode", i."currencyCode", ci."currencyCode") AS currency, t."amount" AS amount
      FROM "CreditNote" t LEFT JOIN "InvoiceClaim" c ON c."id" = t."claimId" LEFT JOIN "SapInvoice" i ON i."id" = t."sapInvoiceId" LEFT JOIN "SapInvoice" ci ON ci."id" = c."sapInvoiceId" WHERE t."isDemo" = false`,
  },
  {
    name: "deliveries", audience: "staff", about: "One row per order that left, by the day it left. Left is not delivered, and delivered is not accepted.",
    sql: `SELECT r."id" AS delivery_id, r."orderId" AS order_id, o."customerId" AS customer_id, r."tripId" AS trip_id, ${HARARE('COALESCE(r."departedAt", e."recordedAt")')} AS left_day, o."requestedDeliveryDate" AS requested_day, ${HARARE('e."recordedAt"')} AS recorded_day,
        CASE e."outcome"::text WHEN 'ACCEPTED_IN_FULL' THEN 'Accepted in full' WHEN 'PARTIALLY_REJECTED' THEN 'Some goods came back' WHEN 'FULLY_REJECTED' THEN 'Refused' ELSE 'No delivery recorded' END AS result,
        e."id" IS NOT NULL AS delivered,
        CASE WHEN o."requestedDeliveryDate" IS NULL THEN NULL WHEN e."id" IS NOT NULL THEN ${HARARE('e."recordedAt"')} <= o."requestedDeliveryDate" WHEN o."requestedDeliveryDate" < ${HARARE("NOW()")} THEN false END AS on_time,
        o."currency" AS currency, v.value, CASE WHEN e."id" IS NOT NULL THEN v.came_back END AS came_back_value
      FROM "DispatchRecord" r JOIN "CustomerOrder" o ON o."id" = r."orderId" LEFT JOIN "DeliveryRecord" e ON e."dispatchRecordId" = r."id"
      CROSS JOIN LATERAL (SELECT CASE WHEN BOOL_AND(${PRICE} IS NOT NULL) THEN SUM(k."dispatchedQuantity" * ${PRICE}) END AS value, CASE WHEN BOOL_AND(${PRICE} IS NOT NULL) THEN SUM(COALESCE(y."rejectedQuantity", 0) * ${PRICE}) END AS came_back FROM "DispatchLine" k JOIN "OrderLine" l ON l."id" = k."orderLineId" LEFT JOIN "DeliveryLine" y ON y."dispatchLineId" = k."id" WHERE k."dispatchRecordId" = r."id") v
      WHERE r."isDemo" = false AND o."isDemo" = false AND r."status"::text IN ('DEPARTED','DELIVERED') AND COALESCE(r."departedAt", e."recordedAt") IS NOT NULL`,
  },
  {
    name: "returned_goods", audience: "staff", about: "Lines rejected at delivery, at order price. A loss only when thrown away.",
    sql: `SELECT y."id" AS returned_line_id, r."id" AS delivery_id, r."orderId" AS order_id, o."customerId" AS customer_id, l."productId" AS product_id, COALESCE(p."itemName", l."originalProductDescription") AS product, ${UNIT('l."requestedUnitCode"')} AS unit, ${HARARE('e."recordedAt"')} AS delivered_day,
        y."rejectedQuantity" AS came_back_quantity, o."currency" AS currency, y."rejectedQuantity" * ${PRICE} AS came_back_value, COALESCE(NULLIF(TRIM(y."rejectionReason"), ''), 'No reason given') AS reason,
        CASE WHEN y."dispositionRecordedAt" IS NULL THEN 'Not recorded' WHEN COALESCE(y."writtenOffQuantity", 0) > 0 THEN 'Thrown away' ELSE 'Resold or back in stock' END AS outcome, CASE WHEN y."dispositionRecordedAt" IS NOT NULL THEN COALESCE(y."writtenOffQuantity", 0) END AS thrown_away_quantity
      FROM "DeliveryLine" y JOIN "DeliveryRecord" e ON e."id" = y."deliveryRecordId" JOIN "DispatchRecord" r ON r."id" = e."dispatchRecordId" JOIN "CustomerOrder" o ON o."id" = r."orderId" JOIN "DispatchLine" k ON k."id" = y."dispatchLineId" JOIN "OrderLine" l ON l."id" = k."orderLineId" LEFT JOIN "Product" p ON p."id" = l."productId"
      WHERE o."isDemo" = false AND r."status"::text = 'DELIVERED' AND y."rejectedQuantity" > 0`,
  },
  {
    name: "trips", audience: "staff", about: "Trips that left, without their cost.",
    sql: `SELECT t."id" AS trip_id, t."reference" AS reference, ${HARARE('t."departedAt"')} AS left_day, COALESCE(c."name", 'No route on the trip') AS route, v."registrationNumber" AS truck,
        CASE WHEN EXISTS (SELECT 1 FROM "TripCostLine" h WHERE h."tripId" = t."id" AND h."voidedAt" IS NULL AND h."category"::text = 'VEHICLE_HIRE') OR v."isHired" THEN 'Hired' WHEN v."isHired" = false THEN 'Ours' ELSE 'Not said' END AS whose_truck,
        d."name" AS driver, t."status"::text AS status, CASE WHEN t."odometerEndKm" >= t."odometerStartKm" THEN t."odometerEndKm" - t."odometerStartKm" END AS km
      FROM "Trip" t JOIN "Vehicle" v ON v."id" = t."vehicleId" JOIN "Personnel" d ON d."id" = t."driverId" LEFT JOIN "Corridor" c ON c."id" = t."corridorId"
      WHERE t."isDemo" = false AND t."departedAt" IS NOT NULL AND t."status"::text NOT IN ('PLANNED','CANCELLED')`,
  },
  {
    name: "order_salespeople", audience: "managers", about: "The salesperson named on each order. Empty: credited to nobody.",
    sql: `SELECT o."id" AS order_id, COALESCE(u."name", 'No salesperson on the order') AS salesperson FROM "CustomerOrder" o LEFT JOIN "User" u ON u."id" = o."salespersonId" WHERE ${ACCEPTED}`,
  },
  {
    name: "contribution_lines", audience: "managers", about: "USD contribution per order line on a trip, calculated by SalesFlow. Add up only rows where trip_complete is true. Overheads are not in it.",
    sql: `SELECT c.* FROM ${STORE}.contribution_lines c`,
  },
  {
    name: "trip_results", audience: "managers", about: "USD result per trip, calculated by SalesFlow. contribution is empty while a cost or price is missing: that is not zero.",
    sql: `SELECT t.* FROM ${STORE}.trip_results t`,
  },
];

export const STORE_TABLES = [
  `CREATE TABLE IF NOT EXISTS ${STORE}.contribution_lines (trip_id text NOT NULL, trip_day date NOT NULL, trip_complete boolean NOT NULL, order_id text NOT NULL, customer_id text NOT NULL, product_id text, product text NOT NULL, unit text NOT NULL, quantity numeric NOT NULL, sales numeric, purchase_cost numeric, thrown_away numeric, trip_cost_share numeric, contribution numeric, calculated_at timestamptz NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ${STORE}.trip_results (trip_id text PRIMARY KEY, trip_day date NOT NULL, result text NOT NULL, final boolean NOT NULL, sales numeric, purchase_cost numeric, thrown_away numeric, trip_cost numeric, contribution numeric, calculated_at timestamptz NOT NULL)`,
];

const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Everything that builds the two schemas, one statement each. Running it again replaces the views and keeps the stored results. */
export function buildStatements(): string[] {
  return [
    `CREATE SCHEMA IF NOT EXISTS ${STORE}`, `REVOKE ALL ON SCHEMA ${STORE} FROM PUBLIC`, ...STORE_TABLES,
    `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`, `CREATE SCHEMA ${SCHEMA}`, `REVOKE ALL ON SCHEMA ${SCHEMA} FROM PUBLIC`,
    ...VIEWS.flatMap((v) => [`CREATE VIEW ${SCHEMA}.${v.name} AS ${v.sql}`, `COMMENT ON VIEW ${SCHEMA}.${v.name} IS ${literal(v.about)}`]),
  ];
}

/** What one login may read: its own views, never the tables behind them. */
export function grantStatements(audience: Audience): string[] {
  const role = ROLES[audience];
  return [`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${role}`, ...VIEWS.filter((v) => audience === "managers" || v.audience === "staff").map((v) => `GRANT SELECT ON ${SCHEMA}.${v.name} TO ${role}`)];
}

/** A few connections at a time, read-only unless asked otherwise, and cut off when a question takes too long. What really keeps it out is that it has no right to change anything. */
export const limitStatements = (role: string) => [
  `ALTER ROLE ${role} NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5`,
  `ALTER ROLE ${role} SET default_transaction_read_only = on`, `ALTER ROLE ${role} SET statement_timeout = '120s'`, `ALTER ROLE ${role} SET search_path = ${SCHEMA}`,
];
