/**
 * Milestone 43 -- the shared model behind StageTracker. Pure.
 *
 * `toTrackerSteps` turns an ordered list of stage labels plus "how far the record has got" into step states: everything
 * before the reached stage is done, the reached stage is current (or done when it is the last one), a blocked stage is
 * marked blocked instead of current.
 */
export type TrackerState = "done" | "current" | "upcoming" | "blocked";
export type TrackerStep = { key: string; label: string; state: TrackerState; detail?: string };

export function toTrackerSteps(stages: readonly { key: string; label: string; detail?: string }[], reachedIndex: number, blocked = false): TrackerStep[] {
  const last = stages.length - 1;
  const at = Math.max(0, Math.min(last, reachedIndex));
  return stages.map((s, i) => ({
    ...s,
    state: i < at || (i === at && at === last && !blocked) ? "done" : i === at ? (blocked ? "blocked" : "current") : "upcoming",
  }));
}

export function currentStage(steps: readonly TrackerStep[]): TrackerStep | null {
  return steps.find((s) => s.state === "current" || s.state === "blocked") ?? null;
}
