-- Reference case export for ORD-20261219-F2325516 (customer correction).
-- READ-ONLY: every statement is a SELECT. Run each block in the Neon SQL editor and export the results to CSV.
-- Nothing here changes data.

-- 1. The order header (status, customer, location, address, currency, key dates)
SELECT o.id, o.reference, o.status, o."customerId", o."customerLocationId", o."deliveryAddress", o.currency,
       o."customerPoReference", o.source, o."receivedAt", o."approvedAt", o."handedToSapAt", o."invoicedAt",
       o."createdAt", o."updatedAt"
FROM "CustomerOrder" o
WHERE o.reference = 'ORD-20261219-F2325516';

-- 2. Status history (the correction note and every other step)
SELECT h."createdAt", h."fromStatus", h."toStatus", u.email AS changed_by, h.notes
FROM "OrderStatusHistory" h
JOIN "CustomerOrder" o ON o.id = h."orderId"
LEFT JOIN "User" u ON u.id = h."changedById"
WHERE o.reference = 'ORD-20261219-F2325516'
ORDER BY h."createdAt";

-- 3. Audit events on the order and on its lines
SELECT a."createdAt", a.action, a."entityType", a."entityId", u.email AS actor, a."beforeData", a."afterData"
FROM "AuditEvent" a
LEFT JOIN "User" u ON u.id = a."actorId"
WHERE a."entityId" IN (
  SELECT id FROM "CustomerOrder" WHERE reference = 'ORD-20261219-F2325516'
  UNION SELECT l.id FROM "OrderLine" l JOIN "CustomerOrder" o ON o.id = l."orderId" WHERE o.reference = 'ORD-20261219-F2325516'
)
ORDER BY a."createdAt";

-- 4. Both TM customers side by side (SAP codes, branch/store, price list, currency, terms, credit)
SELECT c.id, c.name, c."sapCustomerCode", c."branchCode", c."storeCode", c."currencyCode", c."paymentTermsCode",
       c."creditLimit", c."creditHold", c.status, pl.code AS price_list_code, pl.name AS price_list_name, pl."currencyCode" AS price_list_currency
FROM "Customer" c
LEFT JOIN "PriceList" pl ON pl.id = c."priceListId"
WHERE c.name IN ('TM Supermarkets (Pvt) Ltd - Mutare', 'TM Supermarkets (Pvt) Ltd - Sakubva Mutare');

-- 5. Delivery locations of both customers
SELECT c.name AS customer, l.id, l.label, l."addressLine1", l.city, l."isDefault", l."isActive", l.latitude, l.longitude
FROM "CustomerLocation" l
JOIN "Customer" c ON c.id = l."customerId"
WHERE c.name IN ('TM Supermarkets (Pvt) Ltd - Mutare', 'TM Supermarkets (Pvt) Ltd - Sakubva Mutare')
ORDER BY c.name, l."isDefault" DESC;

-- 6. Order lines with prices and costs as they are now
SELECT l."lineNumber", l."originalProductDescription", l."sapItemCodeSnapshot", l."requestedQuantity", l."requestedUnitCode",
       l."customerUnitPrice", l."approvedUnitPrice", l."unitCost", l."unitCostSource", l."productId"
FROM "OrderLine" l
JOIN "CustomerOrder" o ON o.id = l."orderId"
WHERE o.reference = 'ORD-20261219-F2325516'
ORDER BY l."lineNumber";

-- 7. Customer-specific prices for these products, for both branches (to see whether prices differ)
SELECT c.name AS customer, cpp."productId", cpp."currencyCode", cpp."unitPrice", cpp."updatedAt"
FROM "CustomerProductPrice" cpp
JOIN "Customer" c ON c.id = cpp."customerId"
WHERE c.name IN ('TM Supermarkets (Pvt) Ltd - Mutare', 'TM Supermarkets (Pvt) Ltd - Sakubva Mutare')
  AND cpp."productId" IN (SELECT l."productId" FROM "OrderLine" l JOIN "CustomerOrder" o ON o.id = l."orderId" WHERE o.reference = 'ORD-20261219-F2325516');

-- 8. Learned customer aliases pointing at either branch (does PO intake still map to the old one?)
SELECT c.name AS customer, a."rawText", a."timesConfirmed", a."lastConfirmedAt", a."createdAt"
FROM "CustomerAlias" a
JOIN "Customer" c ON c.id = a."customerId"
WHERE c.name IN ('TM Supermarkets (Pvt) Ltd - Mutare', 'TM Supermarkets (Pvt) Ltd - Sakubva Mutare')
ORDER BY a."lastConfirmedAt" DESC NULLS LAST;

-- 9. Source document text, linked quotation, approval requests, and messages sent for this order
SELECT d."createdAt", d."sourceChannel", d."originalFileName", left(d."extractedText", 400) AS extracted_text_start
FROM "OrderDocument" d JOIN "CustomerOrder" o ON o.id = d."orderId" WHERE o.reference = 'ORD-20261219-F2325516';

SELECT q."quotationNumber", q."customerId", q."convertedAt" FROM "Quotation" q
JOIN "CustomerOrder" o ON o.id = q."convertedOrderId" WHERE o.reference = 'ORD-20261219-F2325516';

SELECT r.id, r.status, r."submittedAt", r."decidedAt", r.reason FROM "ApprovalRequest" r
JOIN "CustomerOrder" o ON o.id = r."customerOrderId" WHERE o.reference = 'ORD-20261219-F2325516';

SELECT m."createdAt", m."sentAt", c.name AS customer, m."toAddress", m.subject FROM "OutboundMessage" m
JOIN "CustomerOrder" o ON o.id = m."relatedOrderId" LEFT JOIN "Customer" c ON c.id = m."customerId"
WHERE o.reference = 'ORD-20261219-F2325516' ORDER BY m."createdAt";

-- 10. What happened after the correction: picking, dispatch, trip stop, invoices
SELECT 'picking' AS what, ps.status::text AS status, ps."startedAt" AS at FROM "PickingSession" ps JOIN "CustomerOrder" o ON o.id = ps."orderId" WHERE o.reference = 'ORD-20261219-F2325516'
UNION ALL
SELECT 'dispatch', dr.status::text, dr."departedAt" FROM "DispatchRecord" dr JOIN "CustomerOrder" o ON o.id = dr."orderId" WHERE o.reference = 'ORD-20261219-F2325516'
UNION ALL
SELECT 'invoice ' || i."sapDocNum" || ' cust ' || coalesce(i."customerSapCode", '?'), CASE WHEN i."isCancelledOrReversed" THEN 'cancelled' ELSE 'live' END, i."invoiceDate"
FROM "SapInvoice" i JOIN "CustomerOrder" o ON o.id = i."matchedOrderId" WHERE o.reference = 'ORD-20261219-F2325516';
