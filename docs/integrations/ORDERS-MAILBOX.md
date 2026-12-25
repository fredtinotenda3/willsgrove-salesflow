# Connecting orders@willsgrove.co.zw (Microsoft 365) to SalesFlow

Every customer email to **orders@willsgrove.co.zw** then appears in **Sell → Message inbox** within seconds, with its
PO attached. Staff open it and press **Create the order from this email**: the New order page reads the PO (PDF,
Excel, CSV, or the email text) and fills the customer, PO number, delivery address and lines for checking. Nothing
becomes an order without a person saving it.

SalesFlow only **reads** the mailbox. It never marks mail as read, moves or deletes it; Outlook users see no change.

## What your Microsoft 365 administrator does (about 15 minutes)

1. **Register an app** — Microsoft Entra admin centre → *App registrations* → *New registration*.
   Name: `Willsgrove SalesFlow – orders mailbox`. Supported account types: *this organisation only*. No redirect URI.
   Note the **Application (client) ID** and the **Directory (tenant) ID**.
2. **Give it read access to mail** — *API permissions* → *Add a permission* → *Microsoft Graph* → *Application
   permissions* → **Mail.Read** → *Grant admin consent*.
3. **Restrict it to the orders mailbox only** (important: without this, Mail.Read covers every mailbox). In Exchange
   Online PowerShell:
   ```powershell
   New-DistributionGroup -Name "SalesFlow mailbox access" -Type Security -Members orders@willsgrove.co.zw
   New-ApplicationAccessPolicy -AppId <Application (client) ID> -PolicyScopeGroupId "SalesFlow mailbox access" -AccessRight RestrictAccess -Description "SalesFlow reads only orders@"
   Test-ApplicationAccessPolicy -AppId <Application (client) ID> -Identity orders@willsgrove.co.zw   # AccessCheckResult: Granted
   Test-ApplicationAccessPolicy -AppId <Application (client) ID> -Identity someone.else@willsgrove.co.zw   # Denied
   ```
4. **Create a client secret** — *Certificates & secrets* → *New client secret* (24 months). Copy the **Value** once.
   Put a reminder in the calendar to renew it before it expires.

## What you set in Vercel (Project → Settings → Environment Variables, Production)

| Variable | Value |
|---|---|
| `GRAPH_TENANT_ID` | Directory (tenant) ID |
| `GRAPH_CLIENT_ID` | Application (client) ID |
| `GRAPH_CLIENT_SECRET` | the client secret **Value** |
| `ORDERS_MAILBOX` | `orders@willsgrove.co.zw` (this is also the default) |
| `GRAPH_WEBHOOK_SECRET` | any random text of 32+ characters (e.g. from a password generator) |
| `APP_BASE_URL` | already set — the site's https address |
| `CRON_SECRET` | already set (used by the invoice-ageing job) |

Redeploy. Then, as a sales manager or administrator, open **Message inbox** and press **Check
orders@willsgrove.co.zw now** — the last 3 days of the inbox are read. The daily job (06:10 Harare) switches on the
live notifications and re-reads the last 3 days every day, so an email missed by a notification is still picked up.

## How it behaves

- Each email is recorded **once** (keyed on its Internet message id), however many times it is seen.
- Attachments kept: PDF, JPEG/PNG photos, Excel `.xlsx`, CSV/text. Anything else (Word files, forwarded emails,
  files over 20 MB) is **listed in the message** so staff know to open the email in Outlook. Signature logos are
  ignored.
- Replies sent **from** orders@ are not treated as customer orders.
- If the Microsoft secret is wrong or expired, "Check now" says so in plain words (it never looks like an empty
  inbox). Renew the secret in Entra and update `GRAPH_CLIENT_SECRET`.
- Scanned or photographed POs need the vision reader (`ANTHROPIC_API_KEY`); PDFs printed from a system (like the TM
  purchase orders) and Excel/CSV files are read without it.

## Not done here

- **Sending** email (invitations, customer notifications) is separate: it needs a sending domain (SPF/DKIM/DMARC).
  Sending as orders@ through the same app would need the `Mail.Send` permission — decide that when email
  notifications are switched on.
