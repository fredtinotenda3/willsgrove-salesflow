# M28 - Contribution audit

Contribution = TSP - TPP - written-off goods - trip cash cost. It is never called "net profit". Overheads are excluded.

## What the audit checked (and found correct)
- TSP: accepted quantity once delivered, else dispatched, times `approvedUnitPrice ?? customerUnitPrice` (prices as entered, USD).
- TPP: the same quantity times the line's unit cost, line by line, in the line's own unit. Never averaged, never converted.
- Write-offs: written-off quantity times unit cost, only after staff record a disposition. Unrecorded rejected goods count as back in stock and are flagged.
- Trip cost: the advance (provisional) until settled, then the actual spend. Shared per drop, then by value. Other cost lines (standard running cost etc.) stay a memo.
- Partial: never a complete figure. Only COMPLETE trips make the Director's complete total.
- Invoice total is checked against the order and flagged when it differs.

## What was fixed
1. **Rounding.** The trip figure was the sum of already-rounded invoice figures, so it could differ by a cent from TSP - TPP - cost. It is now summed from exact figures and rounded once.
2. **Settlement that does not balance.** A settled trip uses the recorded spend. When the advance is not fully accounted for (for example a driver allowance never entered), the panel and the Director report now say so. The figure itself is unchanged.
3. **Cost source and date.** One shared rule (`lib/contribution/line-unit-cost.ts`) is used by the trip result, the Director report and the plan screen: the latest dated product cost in the line's unit, else the cost entered on the order line, else not costed. A cost taken from the order line is dated the day it was entered (it used to show the trip date) and the panel says how many lines use one.
4. **Trip date.** The cost date is the Harare calendar day of departure, not the UTC day, so an early-morning departure reads that day's cost.
5. **Plan trip.** Shows an estimated contribution = sales - goods cost - cash given, only when every price, cost and the cash exist; otherwise it says why it is not shown. Purchase costs are read and sent only for users with the prices permission.
6. **Wording.** "Net profit" is gone from the trip graphs and the Director chart. A guard test fails if it returns. The older Profitability report carries a note that it is not the Contribution figure (it also counts other trip cost lines).

## Needs checking on the live database
- Open a settled trip and confirm the Contribution equals TSP - TPP - trip cost to the cent.
- A trip with an unaccounted advance shows the new warning; entering the missing spend clears it.
- Plan a trip as a manager (estimate visible) and as a user without the prices permission (no estimate, no costs in the page).
