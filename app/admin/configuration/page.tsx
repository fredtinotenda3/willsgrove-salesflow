import Link from "next/link";
import { getSettingValues, getStoredSettingKeys } from "@/lib/admin/settings-store";
import { SETTING_DEFINITIONS, type SettingGroup } from "@/lib/admin/settings-registry";
import { PageHeader, Panel as SectionCard } from "../_components/ui";
import { requireAdminPage } from "../_components/admin-shell";
import { SettingRow } from "../_components/setting-row";

export const instant = false;

const GROUPS: { id: SettingGroup; title: string; description: string }[] = [
  { id: "quotations", title: "Quotations", description: "Defaults used when sales staff create quotations." },
  { id: "assistant", title: "Customer assistant", description: "What the assistant may do with customer messages. It answers only from the customer's own records, and email and WhatsApp replies are always sent by a person." },
  { id: "messages", title: "Messages to customers", description: "Whether SalesFlow writes to customers by itself. Turn this on only when email sending is set up and tested." },
  { id: "outlook", title: "Forecast and advice", description: "When the Forecast and advice page raises a recommendation or marks a customer as needing attention. These are points for review, not targets." },
  { id: "operations", title: "Operations", description: "When operational work is treated as idle." },
  { id: "invoicing", title: "Invoice ageing", description: "How long an order may wait for its SAP invoice after it is sent to invoicing before it is shown as approaching, overdue or significantly overdue, and who is reminded. Reminders appear in the notification bell." },
  { id: "trips", title: "Trips and trip cash", description: "Odometer and receipt rules for trips, and when an unsettled advance counts as overdue. The cash-advance approval limit is set per currency under Approvals > Policies." },
  { id: "routing", title: "Routes and distances", description: "Whether road distances come from the live routing provider or are straight-line estimates. Provider keys are server environment variables, never settings." },
  { id: "director", title: "Director targets", description: "Weekly targets for the Director's views. Leave at 0 when no target has been agreed: the views then say \"no target set\" instead of computing a pace." },
  { id: "management", title: "Management recommendations", description: "The review lines that turn report data into management findings. A finding is only raised when at least the minimum number of records supports it." },
];

export default async function AdminConfigurationPage() {
  await requireAdminPage();
  const [values, stored] = await Promise.all([getSettingValues(), getStoredSettingKeys()]);
  return (
    <div className="space-y-4">
      <PageHeader title="Business configuration" description="Every change is validated against fixed bounds, needs a reason, takes effect immediately and is recorded in the audit log." />
      <SectionCard title="What is deliberately not configurable">
        <p className="p-4 text-sm text-[#5F6F66]">Sign-in and session rules, role permissions, CSRF protection, financial calculations (claim values, credit notes, currency separation, decimal precision) and the protection of invoiced or delivered records are enforced in code and cannot be changed here. Approval thresholds are managed on the <Link href="/approvals/policies" className="font-semibold text-[#1F7A4D]">approval policies</Link> screen. Notification preferences and per-user permissions are not supported by the current architecture.</p>
      </SectionCard>
      {GROUPS.map((g) => (
        <SectionCard key={g.id} title={g.title} description={g.description}>
          {SETTING_DEFINITIONS.filter((d) => d.group === g.id).map((d) => (
            <SettingRow key={d.key} settingKey={d.key} label={d.label} description={d.description} unit={d.unit} min={d.min} max={d.max} value={values[d.key]} defaultValue={d.defaultValue} effect={d.effect} changedBy={stored.get(d.key)?.updatedByName ?? null} />
          ))}
        </SectionCard>
      ))}
    </div>
  );
}
