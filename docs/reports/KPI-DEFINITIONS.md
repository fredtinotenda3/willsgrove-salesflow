# What each figure means

One definition per figure (Milestone 91). The rules live in `lib/metrics/definitions.ts` and `lib/metrics/order-day.ts`;
pages and exports use those, and the Power BI views will too. USD and ZWG are never added together. Days are Harare days.

| Figure | Definition | Dated by |
|---|---|---|
| Orders received | Orders we accepted. Copies made from an invoice are left out. Not revenue | Order date (entry day if it has none) |
| Invoiced sales | SAP invoices before VAT where SAP's own numbers prove it; reversed ones left out | Invoice date |
| Ordered against invoiced, got and lost | For the orders of a period: ordered, invoiced for them, not supplied | Order date |
| Supplied | 100% less the share lost, by value, on compared orders | Order date |
| Lost sales | Ordered, not supplied, at order price, on compared orders. An estimate | Order date |
| Open claims | Not resolved, rejected or closed. Approved and partly resolved are still open | Now |
| Value of open claims | What is in dispute on open claims, at invoice prices. Not a credit note | Now |
| Goods thrown away | Rejected goods recorded as thrown away, at purchase cost, USD orders | Delivery |
| Goods that came back | Rejected goods at selling price. Not a loss by itself | Delivery |
| Trip cost | The trip's cash (advance until settled, then actual spend) and truck hire | Departure |
| Contribution | Accepted sales less purchase cost, thrown away goods and trip cost. Overheads are not in it | Departure |
| Coverage | Share of sales value whose purchase cost is known | Departure |

`npm run db:check-reports` compares the report totals with a separate count of the records. It only reads.
