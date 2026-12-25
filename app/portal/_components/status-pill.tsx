import { CheckCircle2, CircleDashed, Clock, XCircle } from "lucide-react";

/** Order state in words and an icon -- never colour alone. */
export function StatusPill({ status, stopped }: { status: string; stopped: boolean }) {
  const waiting = status.startsWith("Submitted");
  const done = status === "Delivered";
  const Icon = stopped ? XCircle : done ? CheckCircle2 : waiting ? Clock : CircleDashed;
  const tone = stopped ? "bg-red-50 text-red-800" : done ? "bg-emerald-50 text-emerald-800" : waiting ? "bg-amber-50 text-amber-800" : "bg-sky-50 text-sky-800";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {waiting ? "Waiting for acceptance" : status}
    </span>
  );
}
