/**
 * Milestone 74 -- questions asked in the app's own dialog instead of the browser's confirm() and prompt() windows.
 * Same shape as those (await the answer), so a caller stays one line. One question at a time: a second one asked while
 * the first is open waits its turn. The dialog itself is components/ui/ask.tsx, mounted once in app/layout.tsx.
 */
export type AskOptions = {
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  /** Present = the dialog asks for text; absent = yes or no. */
  input?: { label: string; initial?: string; placeholder?: string; minLength?: number; maxLength?: number };
};
export type AskRequest = AskOptions & { id: number; resolve: (answer: string | null) => void };

let queue: readonly AskRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const current = (): AskRequest | null => queue[0] ?? null;

export function answer(id: number, value: string | null): void {
  const request = queue.find((q) => q.id === id);
  if (!request) return;
  queue = queue.filter((q) => q.id !== id);
  emit();
  request.resolve(value);
}

function ask(options: AskOptions): Promise<string | null> {
  return new Promise((resolve) => {
    queue = [...queue, { ...options, id: nextId++, resolve }];
    emit();
  });
}

/** True only when the person pressed the confirm button. Closing the dialog any other way is a no. */
export const askConfirm = async (options: Omit<AskOptions, "input">): Promise<boolean> => (await ask(options)) !== null;

/** The trimmed text, or null when the person cancelled. */
export const askText = (options: AskOptions & { input: NonNullable<AskOptions["input"]> }): Promise<string | null> => ask(options);

/** Pure: whether the text may be sent. */
export function textIsReady(input: AskOptions["input"], text: string): boolean {
  if (!input) return true;
  const length = text.trim().length;
  return length >= (input.minLength ?? 1) && length <= (input.maxLength ?? 500);
}
