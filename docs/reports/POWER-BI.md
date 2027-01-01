# Power BI

Power BI reads SalesFlow through read-only views. It cannot change anything, and it shows the same figures as the
reports. The six reports in SalesFlow do not need it: use it for your own charts.

Nothing is put inside SalesFlow from Power BI, and nothing is shared online. Sharing a Power BI report needs a paid
licence for each person, so agree that cost first. Power BI Desktop itself is free.

## Set it up

1. `npm run db:powerbi` creates the views and compares them with the reports. Every line must say SAME.
2. `npm run db:powerbi -- --login managers` makes the login and shows its password once. Keep it in a password manager.
   Use `--login staff` for somebody who may not see costs.
3. In Power BI Desktop: Get data, PostgreSQL database. Type the server and the database the command showed. Choose Import.
4. On the sign-in window choose Database, and type the user and the password.
5. Open `reporting` and tick the views you need.

Never use the login of SalesFlow itself (the one in `.env`): it can change and delete everything. Do not make the login
in the Neon console either: Neon gives those wide rights.

## The views

| View | What it holds | Who |
|---|---|---|
| calendar | One row per day | all |
| customers, products | Names and codes. No e-mail, phone, tax number or address | all |
| orders, order_lines | Accepted orders by order date: ordered, invoiced for it, not supplied | all |
| orders_waiting | What waits now, and on which step. Not for a period | all |
| sap_invoices, sap_invoice_lines | SAP invoices by invoice date, before VAT | all |
| claims, credit_notes | Claimed, approved and credited, kept apart | all |
| deliveries, returned_goods, trips | Goods that left, what came back, and the trips without their cost | all |
| order_salespeople | The salesperson on each order | managers |
| contribution_lines, trip_results | The contribution, worked out by SalesFlow | managers |

What each figure means is in [KPI-DEFINITIONS.md](KPI-DEFINITIONS.md).

## Rules for a correct chart

- **One currency at a time.** Put `currency` on the page as a filter and choose USD or ZWG. Never add the two.
- **Invoiced sales:** only `basis` = ACTUAL. The others have no proven value, and their value is empty on purpose.
- **Contribution:** only rows where `trip_complete` is true. It is USD, and overheads are not in it: do not call it profit
  of the company.
- **Empty is not zero.** An empty cost or value means it is not known yet.
- **Not supplied** is an estimate at order price. **Claimed** is in dispute. Only **credited** was given back.
- `orders_waiting` is the position at the moment of the refresh: no dates on that chart.

## Relationships

One to many, in one direction. Remove any other that Power BI guesses.

| From | To |
|---|---|
| calendar[day] | orders[order_day], sap_invoices[invoice_day], claims[claim_day], deliveries[left_day], trips[left_day] |
| customers[customer_id] | orders, sap_invoices, claims, deliveries, contribution_lines, orders_waiting |
| products[product_id] | order_lines, contribution_lines, returned_goods |
| orders[order_id] | order_lines |
| sap_invoices[invoice_id] | sap_invoice_lines |
| trips[trip_id] | contribution_lines, trip_results |

## Measures to start with

```
Ordered USD = CALCULATE ( SUM ( order_lines[ordered_value] ), orders[currency] = "USD" )
Not supplied USD = CALCULATE ( SUM ( order_lines[not_supplied_value] ), orders[currency] = "USD" )
Invoiced USD = CALCULATE ( SUM ( sap_invoices[net_value] ), sap_invoices[basis] = "ACTUAL", sap_invoices[currency] = "USD" )
Contribution USD = CALCULATE ( SUM ( contribution_lines[contribution] ), contribution_lines[trip_complete] = TRUE () )
Accepted in full % = DIVIDE ( CALCULATE ( COUNTROWS ( deliveries ), deliveries[result] = "Accepted in full" ), CALCULATE ( COUNTROWS ( deliveries ), deliveries[delivered] = TRUE () ) )
```

## How fresh it is

The views read the records at the moment you press Refresh. The contribution is stored each morning by the daily check
(`/api/cron/invoice-ageing`) and whenever `npm run db:powerbi` runs; `calculated_at` says when. So on a day when costs
were just filled in, run the command before you refresh.

## Keep it safe

- A Power BI file holds a copy of the data. A file made with the managers' login holds costs: whoever gets the file sees
  them, whatever their rights in SalesFlow.
- A person leaves, or a password was seen: `npm run db:powerbi -- --login managers` gives a new one and the old one stops.
  `--remove-login managers` closes it.
- The command refuses to give a login that could read or change more than its views.
- Before a database change to a column that a view reads, PostgreSQL may refuse the change. Run
  `npm run db:powerbi -- --off`, make the change, and run `npm run db:powerbi` again. Logins stay.

## Automatic refresh online

Not set up. It needs the Power BI website, a licence, and perhaps Microsoft's data gateway on a computer that stays on.
Decide it together with the licence cost.
