"use client";

import { useEffect } from "react";

/** Opening the conversation marks the replies as read. */
export function MarkMessagesRead() {
  useEffect(() => {
    void fetch("/api/portal/messages").catch(() => undefined);
  }, []);
  return null;
}
