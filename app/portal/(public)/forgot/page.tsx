import Link from "next/link";
import { PublicShell } from "../shell";

/** Milestone 54 -- email is not set up yet, so a new password link comes from Willsgrove staff. */
export default function PortalForgotPage() {
  return (
    <PublicShell title="Forgotten your password?" intro="Ask your Willsgrove sales contact for a new password link. It works once and for 24 hours.">
      <Link href="/portal/login" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
        Back to sign in
      </Link>
    </PublicShell>
  );
}
