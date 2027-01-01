# What each figure means

One definition per figure (Milestone 91). The rules live in `lib/metrics/definitions.ts` and `lib/metrics/order-day.ts`;
pages, exports and the Power BI views ([POWER-BI.md](POWER-BI.md)) use those. USD and ZWG are never added together. Days are Harare days.

| Figure | Definition | Dated by |
|---|---|---|
| Orders received | Orders we accepted. Copies made from an invoice are left out. Not revenue | Order date (entry day if it has none) |
| Invoiced sales | SAP invoices before VAT where SAP's own numbers prove it; reversed ones left out | Invoice date |
| Ordered against invoiced, got and lost | For the orders of a period: ordered, invoiced for them, not supplied | Order date |
| Supplied | 100% less the share lost, by value, on compared orders | Order date |
| Lost sales | Ordered, not supplied, at order price, on compared orders. An estimate | Order date |
| What became of the orders | Ordered = invoiced + not supplied + waiting for its invoice + other difference (price, quantity, or an invoice line not linked to its order; below zero when SAP invoiced more). Always adds up | Order date |
| Short for another reason | Short on the invoice but not recorded as a lost sale: the customer asked for less, another invoice is to come, left off by mistake | Order date |
| Another price | Invoiced value less invoiced quantity at the order price, beyond SAP's rounding to the cent. Below and above are listed apart | Order date |
| Not on the order | Invoice lines of an order's invoice that are linked to no order line. Shown beside the figures, never in them | Order date |
| Orders waiting | Accepted orders at one of the four steps of the Orders page. Age runs from the start of the step | Now |
| Late | Longer than 1 day at Received, 2 at To compare, 1 at Ready to dispatch, 2 at Out for delivery (`WAITING_STEPS`) | Now |
| Open claims | Not resolved, rejected or closed. Approved and partly resolved are still open | Now |
| Value of open claims | What is in dispute on open claims, at invoice prices. Not a credit note | Now |
| Salesperson | The salesperson named on the order, not who typed it in. Orders without one are credited to nobody | Order date |
| SAP invoices | Net of VAT, all SAP invoices that show it, with or without an order here. Credit notes beside it, not taken off | Invoice date |
| Claims raised | What customers claimed, by the day they raised it. Claimed less rejected, settled without a credit note and still open is what SAP credited | Claim date |
| Approved, not credited | Newest approved amount of a claim less its SAP credit notes | Now |
| Credited by SAP | Credit notes, linked to a claim or not | Credit note date |
| Goods thrown away | Rejected goods recorded as thrown away, at purchase cost, USD orders | Delivery |
| Goods that came back | Rejected goods at selling price. Not a loss by itself | Delivery |
| Delivered | Orders that left and have a recorded delivery, accepted or not | Departure |
| Accepted in full | Share of delivered orders from which nothing came back | Departure |
| On the day asked for | Delivery recorded on the requested day or before, of the orders with a requested day. Not delivered after that day counts as late | Departure |
| Trip cost per $100 | Trip cost over the value of the goods carried, only on trips with a cost and every price | Departure |
| Cash not accounted for | Cash given less spent less brought back, on settled trips with their spend written down. A trip settled without any spend is listed apart | Departure |
| Trip cost | The trip's cash (advance until settled, then actual spend) and truck hire | Departure |
| Contribution | Accepted sales less purchase cost, thrown away goods and trip cost. Overheads are not in it | Departure |
| Contribution of a customer, product, route or order | The same contribution. An order's trip cost is shared over its lines by selling value. Only trips with every cost known; every table adds up to the same total | Departure |
| Coverage | Share of sales value whose purchase cost is known | Departure |

`npm run db:check-reports` compares the report totals with a separate count of the records. It only reads. `npm run db:powerbi` does the same for the Power BI views.
