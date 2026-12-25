import { redirect } from "next/navigation";

/**
 * M58 -- the picking queue is retired: comparing each order with its SAP invoice replaced picking, and every order
 * that was waiting here is on "Waiting for comparison". The address stays so old links and bookmarks still work.
 * (Dispatch and delivery for one order remain at /fulfilment/[id].)
 */
export default function FulfilmentQueuePage() {
  redirect("/invoicing");
}
