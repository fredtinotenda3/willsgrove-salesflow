import type { RateKind } from "@/lib/trips/rates-core";

/**
 * Milestone 32 -- the standard amounts found in the cash book
 * (CASH_BREAKDOWN_2025.xlsx: 646 daily sheets, 1 Jan 2025 to 12 Dec 2026).
 * Loaded as DRAFTS only: nothing here fills a trip until an administrator
 * has checked and approved it. Figures that were not clearly standard in the
 * cash book are left out rather than guessed.
 */

export type SeedRoute = { name: string; matchTerms: string; dieselLitres?: string };
export type SeedRate = { kind: RateKind; route: string | null; amountUsd: string; validFrom: string; validTo: string | null; evidence: string; note?: string };

export const SEED_ROUTES: SeedRoute[] = [
  { name: "Marondera", matchTerms: "" },
  { name: "Honde", matchTerms: "honde valley" },
  { name: "Mount Darwin", matchTerms: "mt darwin, mtdarwin", dieselLitres: "150" },
  { name: "Bindura", matchTerms: "" },
  { name: "Eskbank", matchTerms: "" },
  { name: "Muzarabani", matchTerms: "mzarabani", dieselLitres: "150" },
  // Milestone 60: routes on the "Trip Cost" sheet. Chipinge has no litres: the sheet's 80 L needs confirming
  // (Mutare, on the way, is 200 L). Its toll is loaded as written.
  { name: "Masvingo", matchTerms: "", dieselLitres: "200" },
  { name: "Zvishavane", matchTerms: "", dieselLitres: "240" },
  { name: "Gweru", matchTerms: "", dieselLitres: "200" },
  { name: "Shurugwi", matchTerms: "", dieselLitres: "200" },
  { name: "Mutare", matchTerms: "", dieselLitres: "200" },
  { name: "Chipinge", matchTerms: "" },
  { name: "Kariba", matchTerms: "", dieselLitres: "240" },
  { name: "Kariba + Barracks", matchTerms: "", dieselLitres: "290" },
];

const BOOK = "Cash book 2025-26";

const SHEET = "Trip Cost sheet";
const SHEET_NOTE = "The sheet shows no start date: set the right one before approving.";
const sheetToll = (route: string, amountUsd: string): SeedRate => ({ kind: "TOLLS", route, amountUsd, validFrom: "2026-12-01", validTo: null, evidence: `${SHEET}: tolls $${amountUsd}`, note: SHEET_NOTE });

export const SEED_RATES: SeedRate[] = [
  sheetToll("Masvingo", "80"),
  sheetToll("Zvishavane", "100"),
  sheetToll("Gweru", "80"),
  sheetToll("Shurugwi", "100"),
  sheetToll("Mutare", "60"),
  sheetToll("Chipinge", "80"),
  sheetToll("Kariba", "40"),
  sheetToll("Kariba + Barracks", "40"),
  { kind: "TOLLS", route: "Marondera", amountUsd: "20", validFrom: "2025-01-01", validTo: null, evidence: `${BOOK}: $20 on 92% of Marondera toll lines` },
  { kind: "TOLLS", route: "Honde", amountUsd: "100", validFrom: "2025-01-01", validTo: null, evidence: `${BOOK}: $100 on 83% of Honde toll lines` },
  { kind: "TOLLS", route: "Mount Darwin", amountUsd: "40", validFrom: "2025-01-01", validTo: null, evidence: `${BOOK}: $40 on 70% of Mt Darwin toll lines` },
  { kind: "TOLLS", route: "Bindura", amountUsd: "20", validFrom: "2025-01-01", validTo: "2025-12-31", evidence: `${BOOK}: $20 was usual in 2025` },
  { kind: "TOLLS", route: "Bindura", amountUsd: "16", validFrom: "2026-01-01", validTo: null, evidence: `${BOOK}: $16 on 61% of Bindura toll lines` },
  { kind: "TOLLS", route: "Eskbank", amountUsd: "6", validFrom: "2025-01-01", validTo: null, evidence: `${BOOK}: $6 most often`, note: "Both $6 and $8 were paid at Eskbank, possibly by vehicle size. Check before approving." },
  { kind: "TOLLS", route: "Muzarabani", amountUsd: "20", validFrom: "2025-01-01", validTo: null, evidence: `${BOOK}: $20 most often at Muzarabani` },
  { kind: "TEAM_MEALS", route: null, amountUsd: "22", validFrom: "2026-01-01", validTo: "2026-03-31", evidence: `${BOOK}: team meals $22, Jan-Mar 2026` },
  { kind: "TEAM_MEALS", route: null, amountUsd: "35", validFrom: "2026-04-01", validTo: null, evidence: `${BOOK}: team meals $35 on 77% of lines from Apr 2026` },
  { kind: "TEAM_MEALS_TRANSPORT", route: null, amountUsd: "50", validFrom: "2026-01-01", validTo: null, evidence: `${BOOK}: team meals and transport $50 on 85% of lines` },
  { kind: "ONE_PERSON_MEALS", route: null, amountUsd: "15", validFrom: "2026-01-01", validTo: "2026-07-31", evidence: `${BOOK}: one person $15 before Aug 2026` },
  { kind: "ONE_PERSON_MEALS", route: null, amountUsd: "20", validFrom: "2026-08-01", validTo: null, evidence: `${BOOK}: one person $20 from Aug 2026` },
  { kind: "TEAM_MEALS", route: "Honde", amountUsd: "20", validFrom: "2026-01-01", validTo: null, evidence: `${BOOK}: Honde meals $20 on 9 of 9 lines`, note: "Lower than the general team rate. Confirm it is the meals rate for the Honde run before approving." },
  { kind: "TEAM_MEALS", route: "Muzarabani", amountUsd: "25", validFrom: "2026-01-01", validTo: null, evidence: `${BOOK}: Muzarabani meals $25 (exception to the general rate)` },
];
