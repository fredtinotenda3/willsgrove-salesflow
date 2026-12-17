# Milestone 32 — Standard trip cash rates

## Why
The cash book (CASH_BREAKDOWN_2025.xlsx, 646 daily sheets, 1 Jan 2025 – 12 Dec 2026) shows that meals are paid at standard amounts and that some routes have a usual toll, but no rate table existed anywhere. Plan trip asked for every amount by hand.

## What it does
- **Routes & costs → Trip cash rates.** A dated, audited table of standard amounts (USD): tolls per route, team meals, team meals + transport, one-person meals, accommodation per night. Each rate has a status:
  - **Draft**: proposed by a sales manager or administrator; never used.
  - **Approved**: approved by an **administrator** only; fills Plan trip while in date.
  - **Retired**: withdrawn; lines already filled from it keep it.
- An approved rate is never edited. A new rate with a later start replaces it: approving it closes the old one the day before. Any other overlap is refused. Approvals are serialised under a Postgres advisory lock.
- **Routes** have match words. Plan trip suggests the routes from the delivery places on the trip (whole-word match) and lists places with no route.
- **Plan trip, step 2.**
  - "Fill standard cash" adds tolls once per route, meals once per trip, and accommodation × nights away. Meals use a route's own rate when it has one (Honde, Muzarabani); otherwise the any-route rate.
  - Each line shows where its figure came from and stays editable. When the amount differs from the standard, the line shows the difference and takes an optional reason.
  - Fuel is never standard. A missing rate is reported, never zero-filled.
- **On the server**, every line claiming a standard is re-checked: the rate must be approved, in date on the trip date (planned departure, else today, Harare calendar day), the right purpose, USD, and a valid quantity. The standard amount is worked out from the stored rate; the browser cannot set it.
- **Trip page.** An "Against the standard" table shows standard, given (including cash typed by hand), spent after settlement, and spent vs standard, with the reasons given.
- **New cash purposes:** Meals, Accommodation.

## Data
- Migration `20261218090000_m32_trip_cash_rates` only adds tables, columns and constraints. Existing trips and advances keep their values.
- Database checks: amount > 0; end date not before start date; tolls need a route; a standard on an advance line is all-or-nothing; route names unique ignoring case.
- Seed: `npm run db:seed-trip-cash-rates` (dry run) and `-- --apply`. This loads 6 routes and 14 **draft** rates from the cash book, each with its evidence. It is idempotent. Eskbank tolls ($6 and $8 both paid) and Honde meals ($20, below the general rate) carry a "check before approving" note.

## Not done (deliberately)
- No vehicle type on tolls: vehicles only have a free-text description. If Eskbank's $6/$8 split turns out to be by vehicle, add a vehicle class first.
- No "Director" role exists; approval is the Administrator role.
- The older per-place toll and allowance defaults (Trip defaults tab) still work. Plan trip shows them as secondary once approved rates exist.
