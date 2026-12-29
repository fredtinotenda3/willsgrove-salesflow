import { INTELLIGENCE_THRESHOLDS, type IntelligenceThresholds } from "@/lib/management-intelligence/thresholds";

/**
 * Registry of the business settings an administrator may change (pure).
 *
 * Only keys defined here can be stored. Each has a type, bounds, a default
 * and a plain statement of what it changes, so configuration is validated
 * rather than free-form. This is deliberately a SHORT list of operational
 * review lines and defaults. These are NOT configurable, by design, and are
 * enforced in code: authentication and session rules, role permissions,
 * CSRF, financial calculations (claim value, currency separation, credit
 * notes), approval-policy rules (those have their own managed screen) and
 * historical-record protection.
 */

export type SettingGroup = "management" | "quotations" | "operations" | "invoicing" | "trips" | "routing" | "director" | "assistant" | "outlook" | "messages";

export type SettingDefinition = {
  key: string;
  group: SettingGroup;
  label: string;
  description: string;
  /** "flag" settings take 0 (off) or 1 (on). */
  unit: "count" | "days" | "percent" | "hours" | "flag" | "usd";
  min: number;
  max: number;
  defaultValue: number;
  /** Where the setting takes effect, so nobody configures something that does nothing. */
  effect: string;
};

type ThresholdKey = keyof IntelligenceThresholds;

const mgmt = (key: ThresholdKey, label: string, unit: SettingDefinition["unit"], min: number, max: number, description: string): SettingDefinition => ({
  key: `management.${key}`,
  group: "management",
  label,
  description,
  unit,
  min,
  max,
  defaultValue: INTELLIGENCE_THRESHOLDS[key],
  effect: "Management intelligence on the nine management reports and the Management Action Centre.",
});

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  mgmt("minSample", "Minimum records before a rate is acted on", "count", 1, 100, "Below this many records a rate or share is reported as insufficient evidence."),
  mgmt("pickingAvailabilityLowPercent", "Picking availability: flag below", "percent", 1, 100, "Flag when less than this share of requested quantity is found at picking."),
  mgmt("pickingAvailabilityCriticalPercent", "Picking availability: critical below", "percent", 1, 100, "Escalate to critical below this share. Must be lower than the flag line."),
  mgmt("deliveryAcceptanceLowPercent", "Delivery acceptance: flag below", "percent", 1, 100, "Flag when less than this share of delivered quantity is accepted."),
  mgmt("deliveryAcceptanceCriticalPercent", "Delivery acceptance: critical below", "percent", 1, 100, "Escalate to critical below this share. Must be lower than the flag line."),
  mgmt("outstandingOrderAgeDays", "Outstanding order: flag after", "days", 1, 365, "Flag outstanding orders older than this."),
  mgmt("outstandingOrderCriticalAgeDays", "Outstanding order: critical after", "days", 1, 365, "Escalate to critical after this. Must be longer than the flag age."),
  mgmt("awaitingFulfilmentAgeDays", "Awaiting fulfilment: flag after", "days", 1, 365, "Flag approved orders not yet picked after this long."),
  mgmt("awaitingFulfilmentCriticalAgeDays", "Awaiting fulfilment: critical after", "days", 1, 365, "Escalate to critical after this. Must be longer than the flag age."),
  mgmt("statusConcentrationPercent", "Orders stuck at one stage: flag at", "percent", 10, 100, "Flag when this share of outstanding orders sits at a single stage."),
  mgmt("repeatShortageLines", "Repeated product shortage: lines", "count", 2, 100, "A product with this many short lines is a repeated shortage."),
  mgmt("repeatShortageCriticalLines", "Repeated product shortage: critical at", "count", 2, 200, "Escalate to critical at this many short lines. Must exceed the repeat line."),
  mgmt("repeatCustomerRejections", "Repeated customer rejections", "count", 2, 100, "A customer with this many rejected deliveries in the period is flagged."),
  mgmt("repeatCustomerClaims", "Repeat claims from one customer", "count", 2, 100, "A customer with this many claims is flagged."),
  mgmt("quotationAcceptanceLowPercent", "Quotation acceptance: flag below", "percent", 1, 100, "Flag a low share of issued quotations accepted."),
  mgmt("quotationConversionLowPercent", "Quotation to order conversion: flag below", "percent", 1, 100, "Flag a low share of accepted quotations converted to orders."),
  mgmt("quotationExpiredSharePercent", "Expired quotations: flag at", "percent", 1, 100, "Flag when this share of issued quotations expired."),
  mgmt("reasonConcentrationPercent", "One claim reason: flag above", "percent", 10, 100, "Flag a claim reason that makes up this share of claims."),
  mgmt("slowClaimResolutionDays", "Average claim resolution: flag above", "days", 1, 365, "Flag when resolved claims take longer than this on average."),
  mgmt("failedMessagesCritical", "Failed messages: raise priority at", "count", 1, 1000, "Raise a failed-messages finding to high priority at this many failures."),
  {
    key: "quotation.defaultValidityDays",
    group: "quotations",
    label: "Default quotation validity",
    description: "Number of days a new quotation is valid for when the form is opened. Sales staff can still choose any valid date.",
    unit: "days",
    min: 1,
    max: 365,
    defaultValue: 30,
    effect: "Pre-fills the Valid until date on the New Quotation form.",
  },
  {
    key: "admin.stuckOrderDays",
    group: "operations",
    label: "Stuck order: days without any update",
    description: "An order still in progress that has not changed for this many days is shown as stuck in the Administration Centre and the assignments view.",
    unit: "days",
    min: 1,
    max: 365,
    defaultValue: 7,
    effect: "Administration Centre and Assignment Management.",
  },
  // Milestone 52 -- invoice ageing. The clock starts when picking is authorised and stops once every picked line
  // is invoiced or has a reason that closes it. Hours are elapsed hours, weekends and nights included.
  {
    key: "invoicing.ageingApproachingHours",
    group: "invoicing",
    label: "Waiting for invoice: approaching after (hours)",
    description: "An order still waiting for its SAP invoice this many hours after picking was authorised is shown as approaching, and a first reminder is sent.",
    unit: "hours",
    min: 1,
    max: 720,
    defaultValue: 24,
    effect: "Invoice ageing page and its reminders.",
  },
  {
    key: "invoicing.ageingOverdueHours",
    group: "invoicing",
    label: "Waiting for invoice: overdue after (hours)",
    description: "After this many hours the order is overdue and a second reminder is sent. Must be longer than the approaching line.",
    unit: "hours",
    min: 1,
    max: 720,
    defaultValue: 48,
    effect: "Invoice ageing page and its reminders.",
  },
  {
    key: "invoicing.ageingSignificantlyOverdueHours",
    group: "invoicing",
    label: "Waiting for invoice: significantly overdue after (hours)",
    description: "After this many hours the order is significantly overdue and a final reminder is sent. Must be longer than the overdue line.",
    unit: "hours",
    min: 1,
    max: 720,
    defaultValue: 96,
    effect: "Invoice ageing page and its reminders.",
  },
  {
    key: "invoicing.ageingRemindCapturer",
    group: "invoicing",
    label: "Also remind the person who captured the order",
    description: "1 = the order's capturer and its salesperson also get the reminders for their own orders. 0 = only sales managers, administrators and users allowed to verify invoices get them.",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 0,
    effect: "Who receives invoice ageing reminders.",
  },
  // Milestone 70 -- the customer assistant. Whatever these say, email and WhatsApp replies are only ever drafted.
  { key: "assistant.portalAnswers", group: "assistant", label: "The assistant answers in the portal", description: "1 = a customer signed in to the portal gets an answer at once, written from the records. 0 = every portal message waits for a person.", unit: "flag", min: 0, max: 1, defaultValue: 1, effect: "Portal messages." },
  { key: "assistant.useAi", group: "assistant", label: "Use the AI model to understand messages", description: "1 = the customer's message is sent to the AI provider (needs ANTHROPIC_API_KEY) to find out what is asked. It never writes the answer, a price or a figure. 0 = built-in rules only, and no message leaves SalesFlow.", unit: "flag", min: 0, max: 1, defaultValue: 0, effect: "Portal messages and suggested replies." },
  { key: "assistant.quotationValidDays", group: "assistant", label: "A prepared quotation is valid for (days)", description: "The end date the assistant puts on a quotation it prepares. It can be changed before issuing.", unit: "days", min: 1, max: 90, defaultValue: 7, effect: "Quotations prepared from messages." },
  { key: "assistant.autoIssueQuotations", group: "assistant", label: "Issue portal quotations without approval", description: "1 = a quotation asked for in the portal is issued at once when every line is a known product with an approved price, prices are switched on for the customer and the total is within the limit below. Approval policies still apply. 0 = a person issues every quotation.", unit: "flag", min: 0, max: 1, defaultValue: 0, effect: "Quotations asked for in the portal." },
  { key: "assistant.autoQuoteLimitUsd", group: "assistant", label: "Largest quotation issued without approval (USD)", description: "Used only when quotations are issued without approval. Quotations in another currency always wait for a person.", unit: "usd", min: 0, max: 100000, defaultValue: 500, effect: "Quotations asked for in the portal." },
  // Milestone 72 -- messages SalesFlow sends to customers by itself. Emails a person sends are not affected.
  { key: "messages.autoCustomerMessages", group: "messages", label: "Send automatic messages to customers", description: "1 = the customer is emailed when a quotation is issued, answered or made into an order, when their order leaves, and when a delivery is recorded. 0 = none of these is sent or kept for later. The invoicing file, replies a person sends and messages in the portal always work.", unit: "flag", min: 0, max: 1, defaultValue: 0, effect: "Automatic customer emails and WhatsApp messages." },
  // Milestone 71 -- when the business outlook raises a recommendation. The forecasts themselves have no settings.
  { key: "outlook.oneCustomerPercent", group: "outlook", label: "One customer is too large a share of sales (%)", description: "A recommendation is raised when one customer is at least this share of invoiced sales in the last 13 weeks.", unit: "percent", min: 5, max: 100, defaultValue: 30, effect: "Forecast and advice." },
  { key: "outlook.missingPercent", group: "outlook", label: "Too much of an order not supplied (%)", description: "A customer needs attention, and a product is listed to buy, when at least this share of what is ordered is usually not available.", unit: "percent", min: 1, max: 100, defaultValue: 15, effect: "Forecast and advice." },
  { key: "outlook.dropPercent", group: "outlook", label: "A customer's sales have dropped (%)", description: "A customer needs attention when invoiced sales of the last 8 weeks are at least this much below the 8 weeks before.", unit: "percent", min: 5, max: 100, defaultValue: 40, effect: "Forecast and advice." },
  // Milestone 17A -- trips, cash advances and settlement. The approval
  // threshold for a cash advance is NOT here: it is an approval policy
  // (Approvals > Policies, "Trip cash advance exceeds limit"), set per
  // currency, so it carries an approver role and self-approval rules.
  {
    key: "trips.requireOdometer",
    group: "trips",
    label: "Odometer reading required at departure and return",
    description: "1 = a trip cannot depart or be marked returned without an odometer reading. 0 = the reading is optional and distance shows as missing when it is not given.",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 0,
    effect: "Depart and Return on the trip page.",
  },
  {
    key: "trips.requireReceipts",
    group: "trips",
    label: "Receipt reference required on every settlement line",
    description: "1 = settlement is refused while a spend line has no receipt reference. 0 = a line without a receipt is allowed and flagged \"no receipt\".",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 0,
    effect: "Trip settlement.",
  },
  {
    key: "trips.hiredTruckRateUsd",
    group: "trips",
    label: "Usual hire cost of a hired truck (USD)",
    description: "Filled in on Plan trip when \"Hired truck\" is chosen. It can be changed for each trip.",
    unit: "usd",
    min: 0,
    max: 100000,
    defaultValue: 200,
    effect: "Plan trip.",
  },
  {
    key: "trips.addComparedOrders",
    group: "trips",
    label: "A compared order joins the trip going its way",
    description: "1 = when an order is compared and exactly one trip that has not left goes the same route on its delivery date, the order is added to that trip. 0 = orders are always added by a person.",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 1,
    effect: "After confirming a comparison.",
  },
  {
    key: "trips.closeOnCustomerConfirmation",
    group: "trips",
    label: "A trip closes itself when its deliveries are confirmed",
    description: "1 = when every delivery on a trip has an outcome and the customer confirmed at least one in the portal, the trip is recorded as returned and settled without staff, unless a claim on it is undecided. The spend is still entered by staff; until then the cash given is a provisional cost. 0 = staff always return and settle trips.",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 1,
    effect: "Trips, after a customer confirms a delivery in the portal.",
  },
  {
    key: "trips.settlementDueHours",
    group: "trips",
    label: "Settlement due within (hours after return)",
    description: "A returned trip not settled within this many hours is shown as overdue on the Trips page. 0 = overdue as soon as it is returned.",
    unit: "hours",
    min: 0,
    max: 720,
    defaultValue: 0,
    effect: "Unsettled-advance alert on the Trips page.",
  },
  // Milestone 17B -- routing. API keys are NEVER settings: they live only in
  // environment variables (ORS_API_KEY / GOOGLE_MAPS_SERVER_KEY). This flag
  // is the business switch; live routing runs only when BOTH the key is set
  // and this flag is on.
  {
    key: "routing.liveRoutingEnabled",
    group: "routing",
    label: "Use the live routing engine",
    description: "1 = road distances come from the routing provider configured on the server (MAPS_PROVIDER plus its key). 0 = distances are straight-line estimates and are labelled ESTIMATED.",
    unit: "flag",
    min: 0,
    max: 1,
    defaultValue: 0,
    effect: "Route distance on the trip page, stop-order suggestions and consolidation suggestions.",
  },
  {
    key: "routing.estimatedRoadFactorPercent",
    group: "routing",
    label: "Straight-line to road distance factor",
    description: "Estimated road distance = straight-line distance x this percentage. 100 = straight line, no allowance for roads. Set it from your own odometer history; the figure is always labelled ESTIMATED.",
    unit: "percent",
    min: 100,
    max: 300,
    defaultValue: 100,
    effect: "Every ESTIMATED distance.",
  },
  {
    key: "routing.cacheDays",
    group: "routing",
    label: "Keep routing answers for (days)",
    description: "A route already fetched for the same stops is reused for this many days instead of calling the provider again.",
    unit: "days",
    min: 1,
    max: 365,
    defaultValue: 30,
    effect: "Routing provider usage.",
  },
  // Milestone 17C -- the Director's targets. 0 = no target set, and the
  // views say so instead of inventing one.
  {
    key: "director.weeklySalesTargetUsd",
    group: "director",
    label: "Weekly delivered sales target (USD)",
    description: "Delivered sales value (prices as entered) the business aims for in a calendar week, in USD. 0 = no target set.",
    unit: "count",
    min: 0,
    max: 100000000,
    defaultValue: 0,
    effect: "Pace to target on the Monday, Wednesday and Friday Director views.",
  },
  {
    key: "director.weeklyDeliveriesTarget",
    group: "director",
    label: "Weekly deliveries target",
    description: "Number of deliveries (drops recorded) the business aims for in a calendar week. 0 = no target set.",
    unit: "count",
    min: 0,
    max: 100000,
    defaultValue: 0,
    effect: "Pace to target on the Monday, Wednesday and Friday Director views.",
  },
];

const BY_KEY = new Map(SETTING_DEFINITIONS.map((d) => [d.key, d]));

export function getSettingDefinition(key: string): SettingDefinition | null {
  return BY_KEY.get(key) ?? null;
}

export type SettingValues = Record<string, number>;

/** Effective values: stored overrides (valid ones only) over registry defaults. */
export function resolveSettingValues(stored: { key: string; value: unknown }[]): SettingValues {
  const values: SettingValues = {};
  for (const def of SETTING_DEFINITIONS) values[def.key] = def.defaultValue;
  for (const row of stored) {
    const def = BY_KEY.get(row.key);
    if (def && isValidNumber(def, row.value)) values[def.key] = row.value as number;
  }
  return values;
}

function isValidNumber(def: SettingDefinition, value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= def.min && value <= def.max;
}

/** Pairs where one value must stay strictly below/above another, so an escalation line can never invert. */
const ORDERED_PAIRS: { lower: string; higher: string; message: string }[] = [
  { lower: "management.pickingAvailabilityCriticalPercent", higher: "management.pickingAvailabilityLowPercent", message: "The critical picking availability line must be lower than the flag line." },
  { lower: "management.deliveryAcceptanceCriticalPercent", higher: "management.deliveryAcceptanceLowPercent", message: "The critical delivery acceptance line must be lower than the flag line." },
  { lower: "management.outstandingOrderAgeDays", higher: "management.outstandingOrderCriticalAgeDays", message: "The critical outstanding-order age must be longer than the flag age." },
  { lower: "management.awaitingFulfilmentAgeDays", higher: "management.awaitingFulfilmentCriticalAgeDays", message: "The critical awaiting-fulfilment age must be longer than the flag age." },
  { lower: "management.repeatShortageLines", higher: "management.repeatShortageCriticalLines", message: "The critical shortage line count must exceed the repeat line count." },
  { lower: "invoicing.ageingApproachingHours", higher: "invoicing.ageingOverdueHours", message: "The overdue line must be longer than the approaching line." },
  { lower: "invoicing.ageingOverdueHours", higher: "invoicing.ageingSignificantlyOverdueHours", message: "The significantly overdue line must be longer than the overdue line." },
];

export type SettingChangeCheck = { ok: true; value: number } | { ok: false; message: string };

export function validateSettingChange(key: string, rawValue: unknown, current: SettingValues): SettingChangeCheck {
  const def = BY_KEY.get(key);
  if (!def) return { ok: false, message: "Unknown setting." };
  if (typeof rawValue !== "number" || !Number.isInteger(rawValue)) return { ok: false, message: `${def.label} must be a whole number.` };
  if (rawValue < def.min || rawValue > def.max) return { ok: false, message: `${def.label} must be between ${def.min} and ${def.max}.` };
  const proposed = { ...current, [key]: rawValue };
  for (const pair of ORDERED_PAIRS) {
    if ((pair.lower === key || pair.higher === key) && !(proposed[pair.lower] < proposed[pair.higher])) return { ok: false, message: pair.message };
  }
  return { ok: true, value: rawValue };
}

/** Builds the rule-builder thresholds from effective settings. Keys the registry does not hold fall back to the code default. */
export function thresholdsFromValues(values: SettingValues): IntelligenceThresholds {
  const result: IntelligenceThresholds = { ...INTELLIGENCE_THRESHOLDS };
  for (const key of Object.keys(INTELLIGENCE_THRESHOLDS) as (keyof IntelligenceThresholds)[]) {
    const v = values[`management.${key}`];
    if (typeof v === "number") result[key] = v;
  }
  return result;
}
