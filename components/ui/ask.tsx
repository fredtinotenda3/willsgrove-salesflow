"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { answer, current, subscribe, textIsReady, type AskRequest } from "@/lib/ui/ask-store";

/** Milestone 74 -- the one dialog behind askConfirm() and askText() (lib/ui/ask-store.ts). */
export function AskHost() {
  const request = useSyncExternalStore(subscribe, current, () => null);
  return request ? <Ask key={request.id} request={request} /> : null;
}

function Ask({ request }: { request: AskRequest }) {
  const { input } = request;
  const [text, setText] = useState(input?.initial ?? "");
  const ready = textIsReady(input, text);
  function submit(event: FormEvent) {
    event.preventDefault();
    // React bubbles submits through portals: keep this one out of a form that may hold the button that asked.
    event.stopPropagation();
    if (ready) answer(request.id, input ? text.trim() : "");
  }
  return (
    <AlertDialog open onOpenChange={(open) => (open ? null : answer(request.id, null))}>
      <AlertDialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base">{request.title}</AlertDialogTitle>
            <AlertDialogDescription className={request.description ? "text-sm" : "sr-only"}>{request.description ?? request.title}</AlertDialogDescription>
          </AlertDialogHeader>
          {input ? (
            <div className="space-y-1.5">
              <Label htmlFor="ask-text" className="text-xs font-semibold">{input.label}</Label>
              <Input id="ask-text" autoFocus autoComplete="off" value={text} placeholder={input.placeholder} maxLength={input.maxLength ?? 500} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} className="h-9 text-sm" />
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" size="sm">Cancel</AlertDialogCancel>
            <Button type="submit" size="sm" disabled={!ready} className={request.destructive ? "bg-red-700 text-white hover:bg-red-800" : "bg-[#173D2E] text-white hover:bg-[#24543F]"}>
              {request.confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
