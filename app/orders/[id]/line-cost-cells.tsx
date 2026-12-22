"use client";

/**
 * The two cost cells of an order line (Unit Cost, Total Cost), editable by
 * people with the prices permission (the page only renders this for them and
 * the API checks again). Type a unit cost, or a total and the unit cost is
 * worked out from the quantity. The change is saved when you leave the box or
 * press Enter. Clearing the unit cost removes the cost from the line.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { XL } from "@/app/components/excel-table";
import { totalCost, unitCostFromTotal } from "@/lib/costs/line-cost-math";

const DECIMAL = /^\d{1,14}(\.\d{1,4})?$/;

type Props = { orderId: string; lineId: string; lineNumber: number; quantity: string; currency: string; unitCost: string | null; source: string | null };

export function LineCostCells({ orderId, lineId, lineNumber, quantity, currency, unitCost, source }: Props) {
  const router = useRouter();
  const saved = unitCost ?? "";
  // A typed value is held here until it is saved; null = show the saved cost.
  const [unitDraft, setUnitDraft] = useState<string | null>(null);
  const [totalDraft, setTotalDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const shownUnit = unitDraft ?? saved;
  const shownTotal = totalDraft ?? (totalCost(quantity, shownUnit) ?? "");

  async function save(nextUnit: string) {
    if (saving) return;
    const value = nextUnit.trim();
    if (value === saved.trim() || (value !== "" && saved !== "" && Number(value) === Number(saved))) {
      setUnitDraft(null);
      setTotalDraft(null);
      return;
    }
    if (value !== "" && !DECIMAL.test(value)) {
      toast.error("Not saved", { description: "Unit cost must be a number with up to 4 decimal places." });
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/lines/${lineId}/cost`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unitCost: value === "" ? null : value }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!response.ok || !data.success) {
        toast.error("Cost not saved", { description: data.message ?? "Unable to save the cost." });
        return;
      }
      toast.success(value === "" ? `Line ${lineNumber}: cost removed` : `Line ${lineNumber}: cost saved`);
      setUnitDraft(null);
      setTotalDraft(null);
      router.refresh();
    } catch {
      toast.error("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  const input = "h-7 w-full min-w-0 bg-transparent px-1 text-center text-xs outline-none focus:bg-white focus:ring-1 focus:ring-[#17251E] disabled:opacity-60";
  const enterToSave = (value: () => string) => (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save(value());
    }
  };

  return (
    <>
      <td className={`${XL.td} p-0`}>
        <input
          type="text"
          inputMode="decimal"
          value={shownUnit}
          disabled={saving}
          placeholder="--"
          aria-label={`Unit cost (${currency}), line ${lineNumber}`}
          className={input}
          onChange={(event) => {
            setUnitDraft(event.target.value);
            setTotalDraft(null);
          }}
          onBlur={() => unitDraft !== null && void save(unitDraft)}
          onKeyDown={enterToSave(() => unitDraft ?? saved)}
        />
        {source === "ENTERED" && unitDraft === null && <span className="block pb-0.5 text-[9px] leading-none text-amber-600">typed</span>}
      </td>
      <td className={`${XL.td} p-0`}>
        <div className="flex items-center">
          <input
            type="text"
            inputMode="decimal"
            value={shownTotal}
            disabled={saving}
            placeholder="--"
            aria-label={`Total cost (${currency}), line ${lineNumber}`}
            className={input}
            onChange={(event) => {
              const typed = event.target.value;
              setTotalDraft(typed);
              setUnitDraft(unitCostFromTotal(quantity, typed) ?? "");
            }}
            onBlur={() => totalDraft !== null && void save(unitDraft ?? saved)}
            onKeyDown={enterToSave(() => unitDraft ?? saved)}
          />
          {saving && <Loader2 size={12} className="mr-1 shrink-0 animate-spin text-gray-500" aria-label="Saving" />}
        </div>
      </td>
    </>
  );
}
