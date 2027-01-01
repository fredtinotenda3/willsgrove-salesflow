import type { Sheet } from "@/lib/reporting/workbook";
import { DELIVERY_STATES, type TripGroup } from "./delivery-report-core";
import type { DeliveryReportData } from "./delivery-report";

const OWNER = (hired: boolean | null) => (hired === null ? "Not said" : hired ? "Hired" : "Ours");
export const CASH_STATES = { open: "Not settled yet", unlisted: "Settled, spend not written down", listed: "Settled" } as const;

/** Milestone 96 -- the Trips and delivery report as sheets. Cost columns exist only for a reader who may see costs. */
export function deliverySheets(r: DeliveryReportData, f: { from: string; to: string }): Sheet[] {
  const { deliveries: d, trips: t, cash: c, open } = r;
  const withCost = Boolean(t?.costs);
  const s = c?.settled;
  const summary: (string | number | null)[][] = [["Left from", f.from], ["Left to", f.to]];
  if (d) summary.push(["Orders that left", String(d.left)], ["  delivery recorded", String(d.delivered)], ["  accepted in full", String(d.full)], ["  no delivery recorded", String(d.out)], ["On the day asked for or before, %", d.onTimePercent === null ? "Not known" : String(d.onTimePercent)], ["Goods that came back, at order price", d.rejected]);
  if (t) summary.push(["Trips", String(t.all.trips)], ...(withCost ? [["Trip cost, all trips with a cost", t.costs!.total], ["Trip cost for each 100 of goods", t.all.costPer100 ?? "Not known"], ["Trips without a cost", String(t.noCost)]] : []));
  if (s) summary.push(["Cash given, settled trips", s.given], ["  returned", s.returned], ["  spent, with a receipt", s.withReceipt], ["  spent, without a receipt", s.withoutReceipt], ["  settled, spend not written down", s.unlisted], ["  not accounted for", s.missing], ["  paid by the crew themselves", s.crewPaid]);
  if (open) summary.push(["Trips with cash not settled now, any date", String(open.trips)], ["  of them late", String(open.late)]);
  if (r.failed.length > 0) summary.push(["Could not be loaded", r.failed.join(", ")]);
  summary.push(["Note", `USD. Left is not delivered, and delivered is not accepted.${withCost ? " Cost figures use only trips with a cost and every price." : ""}`]);
  const head = ["Trips", "Orders", "Drops", "Value carried", "Value per trip", ...(withCost ? ["Trips with a cost", "Trip cost", "Cost per drop", "Cost per 100 of goods", "Km", "Cost per km", "Litres per 100 km"] : [])];
  const money = (first: number) => [first + 3, first + 4, ...(withCost ? [6, 7, 8, 10].map((i) => first + i) : [])];
  const cells = (g: TripGroup) => [g.trips, g.orders, g.drops, g.value, g.valuePerTrip, ...(withCost ? [g.counted, g.cost, g.costPerDrop, g.costPer100, g.km || null, g.costPerKm, g.fuelL100] : [])];
  return [
    { title: "Summary", head: ["Figure", "Value"], money: [1], rows: summary },
    ...(d ? [
      { title: "Deliveries", head: ["Order", "Customer", "Trip", "Left", "Asked for", "Recorded", "Days", "On time", "Result", "Value", "Came back"], money: [9, 10], rows: d.rows.map((x) => [x.reference, x.customer, x.tripReference ?? "No trip", x.left, x.asked, x.recorded, x.days, x.onTime === null ? null : x.onTime ? "Yes" : "No", DELIVERY_STATES[x.state], x.value ?? "Not known", x.rejected]) },
      { title: "Customers", head: ["Customer", "Orders left", "Delivered", "Accepted in full", "Accepted in full %", "On time %", "Value", "Came back"], money: [6, 7], rows: d.customers.map((x) => [x.label, x.left, x.delivered, x.full, x.fullPercent, x.onTimePercent, x.value, x.rejected]) },
    ] : []),
    ...(t ? [
      { title: "Routes", head: ["Route", ...head], money: money(1), rows: t.routes.map((x) => [x.label, ...cells(x)]) },
      { title: "Trucks", head: ["Truck", "Whose", ...head], money: money(2), rows: t.trucks.map((x) => [x.label, OWNER(x.hired), ...cells(x)]) },
      { title: "Drivers", head: ["Driver", ...head], money: money(1), rows: t.drivers.map((x) => [x.label, ...cells(x)]) },
      { title: "Trips", head: ["Trip", "Left", "Route", "Truck", "Whose", "Driver", "Orders", "Drops", "Value", "Km", ...(withCost ? ["Trip cost", "Final"] : [])], money: [8, ...(withCost ? [10] : [])], rows: t.rows.map((x) => [x.reference, x.left, x.route, x.truck, OWNER(x.hired), x.driver, x.orders, x.drops, x.value, x.km, ...(withCost ? [x.cost ?? "Not known", x.cost === null ? null : x.provisional ? "No" : "Yes"] : [])]) },
    ] : []),
    ...(withCost ? [{ title: "Trip costs", head: ["Spent on", "Amount", "Share %"], money: [1], rows: t!.costs!.rows.map((x) => [x.category, x.amount, x.percent]) }] : []),
    ...(c ? [{ title: "Trip cash", head: ["Trip", "Left", "Driver", "Truck", "State", "Given", "Spent", "Of it without a receipt", "Returned", "Not accounted for"], money: [5, 6, 7, 8, 9], rows: c.rows.map((x) => [x.reference, x.left, x.driver, x.truck, CASH_STATES[x.state], x.given, x.settled ? x.spent : null, x.settled ? x.noReceipt : null, x.settled ? x.returned : null, x.difference]) }] : []),
  ];
}
