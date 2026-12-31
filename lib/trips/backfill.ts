import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { createPersonnel } from "@/lib/personnel";
import { createVehicle } from "@/lib/vehicles";
import { dispatchableLines } from "@/lib/trips/plan";
import { businessDate } from "@/lib/contribution/line-unit-cost";
import { departTrip, recordTripReturn } from "@/lib/trips/service";
import { recordDelivery } from "@/lib/fulfilment/delivery";
import { addLateOrdersToTrip, addOrdersToTrip, planTrip } from "@/lib/trips/plan";
import { planTripSchema } from "@/lib/trips/plan-core";
import { loadPlanDefaults } from "@/lib/trips/defaults";
import { loadPlanRates } from "@/lib/trips/rates";
import { buildStandardCash, suggestRoutes } from "@/lib/trips/rates-core";
import { suggestDieselLitres } from "@/lib/trips/despatch-core";
import { customerMatches, decideRows, deliveryInstant, departureInstant, invoiceDigits, plate, rowDates, type Sheet, type SheetFile, type SheetRow } from "@/lib/trips/backfill-core";

/**
 * Milestone 62 -- records the trips written on paper despatch sheets, for invoices that have been uploaded and
 * compared: planned, departed, delivered in full and returned on the sheet's dates, leaving only settlement. Uses the
 * same functions the screens use, so every rule still applies. No message is sent to a customer for a past delivery.
 */
export type CashPreview = { purpose: string; amount: string; to: "driver" | "assistant"; basis: string; standardRateId?: string; standardQuantity?: string };

export type SheetPlan = {
  sheet: Sheet;
  hired: boolean;
  orders: { id: string; reference: string; invoices: string[]; left: string; delivered: string }[];
  /** Rows not used, and why. */
  left: { invoice: string; customer: string; reason: string }[];
  /** Why no trip can be recorded for this sheet yet. */
  blockers: string[];
  existing: { id: string; reference: string; status: string } | null;
  /** Null when the sheet's trip already exists: its costs are already on it. */
  costs: { hire: string | null; litres: string | null; cash: CashPreview[]; missing: string[]; routes: string[] } | null;
  crewToAdd: { name: string; role: "DRIVER" | "DRIVER_ASSISTANT" }[];
  addVehicle: boolean;
};

export const sheetMarker = (id: string) => `[despatch-sheet:${id}]`;

async function findPerson(name: string, role: "DRIVER" | "DRIVER_ASSISTANT") {
  return prisma.personnel.findFirst({ where: { name: { equals: name, mode: "insensitive" }, role, status: "ACTIVE", isDemo: false }, select: { id: true } });
}
async function findVehicle(registration: string) {
  const all = await prisma.vehicle.findMany({ where: { isDemo: false }, select: { id: true, registrationNumber: true, status: true } });
  return all.find((v) => plate(v.registrationNumber) === plate(registration)) ?? null;
}

export async function planSheets(file: SheetFile): Promise<{ plans: SheetPlan[]; notOnAnySheet: { invoice: string; order: string | null }[] }> {
  const decisions = decideRows(file.sheets);
  const invoices = await prisma.sapInvoice.findMany({
    where: { isCancelledOrReversed: false },
    select: { sapDocNum: true, assignedOrderId: true, lines: { select: { matchedOrderId: true } } },
  });
  // The app's own rule for which orders an invoice belongs to: the order chosen at verification, and any a line was matched to.
  const ordersOfInvoice = (i: (typeof invoices)[number]) => [...new Set([i.assignedOrderId, ...i.lines.map((l) => l.matchedOrderId)].filter((v): v is string => !!v))];
  const byDigits = new Map<string, typeof invoices>();
  for (const i of invoices) byDigits.set(invoiceDigits(i.sapDocNum), [...(byDigits.get(invoiceDigits(i.sapDocNum)) ?? []), i]);

  const orderIds = [...new Set(invoices.flatMap(ordersOfInvoice))];
  const orders = new Map(
    (
      await prisma.customerOrder.findMany({
        where: { id: { in: orderIds }, isDemo: false },
        select: { id: true, reference: true, status: true, customer: { select: { name: true } }, customerLocation: { select: { label: true, city: true } }, deliveryAddress: true, lines: { select: { id: true } }, dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { id: true } } },
      })
    ).map((o) => [o.id, o])
  );
  const waiting = await dispatchableLines(prisma, [...orders.values()].flatMap((o) => o.lines.map((l) => l.id)));
  const invoicesOfOrder = new Map<string, Set<string>>();
  for (const i of invoices) for (const id of ordersOfInvoice(i)) invoicesOfOrder.set(id, (invoicesOfOrder.get(id) ?? new Set()).add(invoiceDigits(i.sapDocNum)));

  const [{ routes, rates }, defaults, settings, fuelPrices] = await Promise.all([
    loadPlanRates(),
    loadPlanDefaults(),
    getSettingValues(),
    prisma.fuelPrice.findMany({ where: { currency: "USD" }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { pricePerLitre: true, effectiveFrom: true } }),
  ]);

  // Uploaded but not yet verified: the PDF is here, someone still has to check it on screen.
  const unverified = new Set(
    (await prisma.invoiceDocument.findMany({ where: { status: { in: ["UPLOADED", "READ", "READ_FAILED"] }, isDemo: false }, select: { extraction: true } })).flatMap((d) => {
      const n = (d.extraction as { reading?: { invoiceNumber?: unknown } } | null)?.reading?.invoiceNumber;
      return typeof n === "string" ? [invoiceDigits(n)] : [];
    })
  );

  const usedOrders = new Set<string>();
  const plans: SheetPlan[] = [];
  for (const sheet of file.sheets) {
    const hired = file.hiredTrucks.some((h) => plate(h) === plate(sheet.vehicle));
    const left: SheetPlan["left"] = [];
    const chosen = new Map<string, { id: string; reference: string; invoices: string[]; rows: SheetRow[]; places: string }>();
    const onSheet = new Set(decisions.get(sheet.id)!.filter((d) => !d.skip).map((d) => d.row.invoice));

    for (const { row, skip } of decisions.get(sheet.id)!) {
      const drop = (reason: string) => left.push({ invoice: row.invoice || "(blank)", customer: row.customer, reason });
      if (skip) { drop(skip); continue; }
      const found = byDigits.get(row.invoice) ?? [];
      if (found.length === 0) { drop(unverified.has(row.invoice) ? "uploaded but not verified yet: open it, check it and compare" : "not in the system: upload its PDF and compare it"); continue; }
      if (found.length > 1) { drop(`matches more than one invoice (${found.map((f) => f.sapDocNum).join(", ")})`); continue; }
      const linked = ordersOfInvoice(found[0]);
      if (linked.length === 0) { drop("uploaded but not linked to an order"); continue; }
      for (const id of linked) {
        const o = orders.get(id);
        if (!o) { drop("its order is demo data or no longer exists"); continue; }
        const places = [o.customer.name, o.customerLocation?.label, o.customerLocation?.city, o.deliveryAddress].filter(Boolean).join(" ");
        if (!customerMatches(row.customer, places)) { drop(`the sheet says "${row.customer}" but the invoice's order ${o.reference} is for ${o.customer.name} ${o.customerLocation?.label ?? ""}: check the number`); continue; }
        const dispatchable = o.lines.some((l) => waiting.has(l.id));
        if (!dispatchable || o.status !== "READY_TO_INVOICE") {
          drop(o.dispatchRecords.length > 0 ? `order ${o.reference} is already dispatched` : `order ${o.reference} is not ready: compare it with its invoice first`);
          continue;
        }
        const elsewhere = [...(invoicesOfOrder.get(id) ?? [])].filter((n) => !onSheet.has(n));
        if (elsewhere.length) { drop(`order ${o.reference} also has invoice ${elsewhere.join(", ")}, not usable on this sheet: a dispatch would send both`); continue; }
        if (usedOrders.has(id)) { drop(`order ${o.reference} is already taken by an earlier sheet`); continue; }
        const entry = chosen.get(id) ?? { id, reference: o.reference, invoices: [], rows: [], places };
        entry.invoices.push(found[0].sapDocNum);
        entry.rows.push(row);
        chosen.set(id, entry);
      }
    }
    for (const id of chosen.keys()) usedOrders.add(id);

    const existing = await prisma.trip.findFirst({ where: { notes: { contains: sheetMarker(sheet.id) }, status: { not: "CANCELLED" } }, select: { id: true, reference: true, status: true } });
    const blockers: string[] = [];
    const crewToAdd: SheetPlan["crewToAdd"] = [];
    const vehicle = sheet.vehicle ? await findVehicle(sheet.vehicle) : null;
    // A planned trip with nothing new still needs its departure recorded (for example after its cash was approved).
    // On the road, a departed trip is finished as far as the sheet goes: the customers or the office record the rest.
    const unfinished = existing?.status === "PLANNED" || (existing?.status === "DEPARTED" && !sheet.onTheRoad);
    if (chosen.size === 0 && !unfinished) blockers.push(existing ? "nothing new to add" : "no invoice on this sheet is ready to dispatch");
    if (existing && !unfinished && existing.status !== "COMPLETED" && !(existing.status === "DEPARTED" && sheet.onTheRoad)) blockers.push(`its trip ${existing.reference} is ${existing.status.toLowerCase()}: add late invoices by hand`);
    if (!existing) {
      if (sheet.onTheRoad && departureInstant(sheet.date).getTime() > Date.now()) blockers.push("the sheet date has not come yet");
      if (!sheet.onTheRoad && deliveryInstant(sheet.date).getTime() > Date.now()) blockers.push("the sheet date is today or later: run again once the truck is back");
      if (!sheet.vehicle) blockers.push("no truck named: fill in \"vehicle\" for this sheet, and add it to hiredTrucks if it is hired");
      if (!sheet.assistant) blockers.push("no assistant named: fill in \"assistant\" for this sheet");
      if (vehicle && vehicle.status !== "ACTIVE") blockers.push(`vehicle ${vehicle.registrationNumber} is inactive`);
      for (const [name, role] of [[sheet.driver, "DRIVER"], [sheet.assistant, "DRIVER_ASSISTANT"], [sheet.secondAssistant ?? "", "DRIVER_ASSISTANT"]] as const) {
        if (name && !(await findPerson(name, role))) crewToAdd.push({ name, role });
      }
    }

    let costs: SheetPlan["costs"] = null;
    if (!existing) {
      const missing: string[] = [];
      let routeIds: string[];
      if (sheet.routes) {
        routeIds = [];
        for (const n of sheet.routes) {
          const r = routes.find((x) => x.name.toLowerCase() === n.toLowerCase());
          if (r) routeIds.push(r.id);
          else blockers.push(`there is no active route called "${n}"`);
        }
      } else {
        routeIds = suggestRoutes(routes, [...chosen.values()].map((c) => c.places)).routeIds;
        if (routeIds.length === 0 && chosen.size > 0) missing.push("No route matches these places: no tolls or fuel worked out.");
      }
      const standard = buildStandardCash({ routeIds, routes, rates, day: sheet.date, meals: "TEAM_MEALS", nights: sheet.nightsAway ?? 0 });
      const extra = new Set<string>(file.hiredTrucksAlsoGet);
      const wanted = standard.lines.filter((l) => !hired || extra.has(l.category));
      if (hired) for (const c of ["TOLLS", "MEALS", "ACCOMMODATION"]) if (!extra.has(c)) missing.push(`${c.toLowerCase()} not recorded: hired truck (see hiredTrucksAlsoGet).`);
      // A missing rate matters only for cash this truck gets.
      missing.push(...standard.missing.filter((m) => !hired || extra.has(/toll/i.test(m) ? "TOLLS" : /accommodation/i.test(m) ? "ACCOMMODATION" : "MEALS")));
      const cash: CashPreview[] = wanted.map((l) => ({ purpose: l.category, amount: l.amount, to: "driver", basis: l.source, standardRateId: l.rateId, standardQuantity: String(l.quantity) }));

      for (const purpose of hired ? (["ASSISTANT_ALLOWANCE"] as const) : (["DRIVER_ALLOWANCE", "ASSISTANT_ALLOWANCE"] as const)) {
        const a = defaults.allowances.find((x) => x.purpose === purpose);
        if (a && Number(a.amount) > 0) cash.push({ purpose, amount: a.amount, to: purpose === "DRIVER_ALLOWANCE" ? "driver" : "assistant", basis: "Trip defaults allowance" });
        else missing.push(`No ${purpose === "DRIVER_ALLOWANCE" ? "driver" : "assistant"} allowance set under Trip defaults.`);
      }

      const diesel = suggestDieselLitres(routes, routeIds);
      const onDay = fuelPrices.find((p) => p.effectiveFrom.toISOString().slice(0, 10) <= sheet.date);
      const price = onDay ?? fuelPrices[0];
      if (!diesel) missing.push("No diesel litres on the route: no fuel worked out.");
      else if (!price) missing.push("No diesel price on record: no fuel worked out.");
      else {
        const amount = price.pricePerLitre.times(diesel.litres).toFixed(2);
        const later = onDay ? "" : `; no price was recorded for ${sheet.date}, so the price from ${price.effectiveFrom.toISOString().slice(0, 10)} is used`;
        cash.push({ purpose: "FUEL", amount, to: "driver", basis: `${diesel.litres} L (${diesel.route}) x USD ${price.pricePerLitre.toFixed(2)}${later}` });
      }
      costs = { hire: hired ? Number(settings["trips.hiredTruckRateUsd"]).toFixed(2) : null, litres: diesel?.litres ?? null, cash, missing, routes: routes.filter((r) => routeIds.includes(r.id)).map((r) => r.name) };
    }

    plans.push({ sheet, hired, orders: [...chosen.values()].map(({ id, reference, invoices: n, rows }) => ({ id, reference, invoices: n, ...rowDates(sheet, rows) })), left, blockers, existing, costs, crewToAdd, addVehicle: !existing && !vehicle && sheet.vehicle !== "" });
  }

  const written = new Set(file.sheets.flatMap((s) => s.rows.map((r) => r.invoice)));
  const notOnAnySheet = invoices
    .filter((i) => !written.has(invoiceDigits(i.sapDocNum)))
    .map((i) => ({ invoice: i.sapDocNum, order: orders.get(ordersOfInvoice(i)[0] ?? "")?.reference ?? null }));
  return { plans, notOnAnySheet };
}

export type SheetResult = { sheetId: string; ok: boolean; message: string; /** The connection failed, not a rule: worth another try. */ retry?: boolean };

/** Prisma's codes for a lost or timed-out connection or transaction. */
const CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2034"]);
export const isConnectionError = (error: unknown) => {
  const e = error as { code?: unknown; errorCode?: unknown } | null;
  return CONNECTION_CODES.has(String(e?.code ?? e?.errorCode));
};

/**
 * Gives each dispatch the dates written for it, records it delivered in full, and returns the trip -- so settlement is
 * the only step left. A delivery or return that is refused is reported and the trip stays open.
 */
async function finishTrip(tripId: string, plan: SheetPlan, actorId: string): Promise<{ ok: boolean; message: string }> {
  if (plan.sheet.onTheRoad) return { ok: true, message: `${plan.orders.length} order(s) on the road: no delivery and no return recorded` };
  const dates = new Map(plan.orders.map((o) => [o.id, o]));
  const open = await prisma.dispatchRecord.findMany({ where: { tripId, status: "DEPARTED", deliveryRecord: null }, select: { id: true, orderId: true, order: { select: { reference: true } }, lines: { select: { id: true, dispatchedQuantity: true } } } });
  const failed: string[] = [];
  for (const d of open) {
    const when = dates.get(d.orderId) ?? { left: plan.sheet.date, delivered: plan.sheet.date };
    await prisma.dispatchRecord.update({ where: { id: d.id }, data: { departedAt: departureInstant(when.left) } });
    const result = await recordDelivery(d.id, actorId, { lines: d.lines.map((l) => ({ dispatchLineId: l.id, acceptedQuantity: l.dispatchedQuantity.toString(), rejectedQuantity: "0" })), notes: `Delivered in full, entered from the despatch sheet dated ${plan.sheet.date}.` }, {});
    if (!result.ok) { failed.push(`${d.order.reference}: ${result.message}`); continue; }
    await prisma.deliveryRecord.update({ where: { id: result.deliveryRecordId }, data: { recordedAt: deliveryInstant(when.delivered) } });
  }
  if (failed.length) return { ok: false, message: `delivery not recorded for ${failed.join("; ")}` };

  const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId }, select: { status: true } });
  if (trip.status === "DEPARTED") {
    const last = [plan.sheet.date, ...plan.orders.map((o) => o.delivered)].sort().at(-1)!;
    const returned = await recordTripReturn(tripId, undefined, actorId, { odometerOptional: true, returnedAt: deliveryInstant(last) });
    if (!returned.ok) return { ok: false, message: `delivered, but the return was not recorded: ${returned.message}` };
  }
  return { ok: true, message: `${open.length} delivery(ies) recorded, trip returned: only settlement is left` };
}

/**
 * Records every sheet that has no blocker. One sheet failing does not stop the others, a lost connection included.
 * Each step is one transaction, and planSheets() finds a trip by its sheet marker, so planning and applying again
 * carries on from what was saved and never makes a second trip.
 */
export async function applySheets(plans: readonly SheetPlan[], actorId: string): Promise<SheetResult[]> {
  const results: SheetResult[] = [];
  for (const plan of plans) {
    if (plan.blockers.length > 0) continue;
    try {
      results.push(await applySheet(plan, actorId));
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      results.push({ sheetId: plan.sheet.id, ok: false, message: "the connection to the database was lost while saving", retry: true });
    }
  }
  return results;
}

async function applySheet(plan: SheetPlan, actorId: string): Promise<SheetResult> {
  const { sheet } = plan;
  const done = (ok: boolean, message: string): SheetResult => ({ sheetId: sheet.id, ok, message });
  const orderIds = plan.orders.map((o) => o.id);
  const departedAt = departureInstant(sheet.date);

  if (plan.existing) {
    const trip = plan.existing;
    if (trip.status === "PLANNED") {
      const added = orderIds.length ? await addOrdersToTrip(trip.id, orderIds, actorId) : null;
      if (added && !added.ok) return done(false, added.message);
      const departed = await departTrip(trip.id, undefined, actorId, { odometerOptional: true, departedAt });
      if (!departed.ok) return done(false, `${trip.reference} is planned but not departed: ${departed.message}`);
    } else if (orderIds.length) {
      const added = await addLateOrdersToTrip(trip.id, orderIds, actorId);
      if (!added.ok) return done(false, added.message);
    }
    const finished = await finishTrip(trip.id, plan, actorId);
    return done(finished.ok, `${trip.reference}: ${finished.message}`);
  }

  for (const person of plan.crewToAdd) {
    if (await findPerson(person.name, person.role)) continue; // added for an earlier sheet
    const made = await createPersonnel({ name: person.name, role: person.role }, actorId);
    if (!made.ok) throw new Error(made.message);
  }
  if (!(await findVehicle(sheet.vehicle))) {
    const made = await createVehicle({ registrationNumber: plate(sheet.vehicle) }, actorId);
    if (!made.ok) throw new Error(made.message);
  }
  const driverId = (await findPerson(sheet.driver, "DRIVER"))!.id;
  const assistantId = (await findPerson(sheet.assistant, "DRIVER_ASSISTANT"))!.id;
  const secondAssistantId = sheet.secondAssistant ? (await findPerson(sheet.secondAssistant, "DRIVER_ASSISTANT"))!.id : undefined;
  const costs = plan.costs!;
  const input = planTripSchema.safeParse({
    vehicleId: (await findVehicle(sheet.vehicle))!.id,
    driverId,
    assistantId,
    secondAssistantId,
    plannedDepartureAt: departedAt.toISOString(),
    orderIds,
    nightsAway: sheet.nightsAway,
    loaderChecker: sheet.loaderChecker,
    plannedDieselLitres: costs.litres ?? undefined,
    notes: `${sheetMarker(sheet.id)} Entered on ${businessDate(new Date())} from the paper despatch sheet dated ${sheet.date}.${sheet.assignedByOffice ? ` Not written on the sheet, assigned by the office: ${sheet.assignedByOffice}.` : ""}`,
    vehicleHire: costs.hire ? { amount: costs.hire, hiredFrom: "Hired truck (owner not recorded)" } : undefined,
    advances: costs.cash.length
      ? costs.cash.map((c) => ({ currency: "USD", amount: c.amount, purpose: c.purpose, receivedById: c.to === "assistant" ? assistantId : driverId, standardRateId: c.standardRateId, standardQuantity: c.standardQuantity }))
      : undefined,
  });
  if (!input.success) return done(false, input.error.issues.map((i) => i.message).join(" "));
  const planned = await planTrip(input.data, actorId);
  if (!planned.ok) return done(false, planned.message);
  const departed = await departTrip(planned.tripId, undefined, actorId, { odometerOptional: true, departedAt });
  if (!departed.ok) return done(false, `${planned.reference} is planned but not departed: ${departed.message}`);
  const finished = await finishTrip(planned.tripId, plan, actorId);
  return done(finished.ok, `${planned.reference}: ${finished.message}`);
}
