/**
 * Milestone 43 -- the rules a risky action's confirmation follows. Pure, so they are tested once and every dialog
 * behaves the same.
 */
export type ConfirmState = { typed: string; reason: string; pending: boolean };

export function canConfirm(s: ConfirmState, opts: { requireText?: string | null; requireReason?: boolean; minReason?: number }): { ok: boolean; why: string | null } {
  if (s.pending) return { ok: false, why: "Working…" };
  if (opts.requireText && s.typed.trim() !== opts.requireText) return { ok: false, why: `Type ${opts.requireText} to confirm.` };
  const min = opts.minReason ?? 10;
  if (opts.requireReason && s.reason.trim().length < min) return { ok: false, why: `Give a reason of at least ${min} characters.` };
  return { ok: true, why: null };
}
