import Link from "next/link";
import { checkPortalLink } from "@/lib/portal/accounts";
import { PublicShell } from "../../shell";
import { SetPasswordForm } from "../../set-password-form";

/** Milestone 54 -- the invite link a member of staff gave the customer. Shows the form only while the link can still be used. */
export const instant = false;

export default async function PortalInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await checkPortalLink(token, "INVITE");
  if (!link.ok) {
    return (
      <PublicShell title="This link has expired" intro={link.message}>
        <Link href="/portal/login" className="text-sm font-semibold text-[#1F7A4D] hover:underline">
          Go to sign in
        </Link>
      </PublicShell>
    );
  }
  return (
    <PublicShell title={`Welcome, ${link.name}`} intro={`Choose a password for ${link.email}.`}>
      <SetPasswordForm token={token} kind="INVITE" email={link.email} />
    </PublicShell>
  );
}
