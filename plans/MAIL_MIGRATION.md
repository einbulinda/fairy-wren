# Moving mail from Safaricom Business to HostAfrica (HMailPlus)

Hosting stays on DigitalOcean. DNS stays at DigitalOcean too (the nameservers are `ns1–3.digitalocean.com`), so **every DNS change below is made in DigitalOcean → Networking → Domains → fairywren.co.ke**, not at HostAfrica.

## Today (public DNS, 2026-12-11)

| Record | Value |
|---|---|
| MX | `rat-01`/`rat-02` (priority 0) and `rat-03`/`rat-04` (priority 10) `.safaricombusiness.co.ke` |
| `mail` A | `41.80.37.33` (Safaricom) |
| SPF (TXT @) | `v=spf1 redirect=_spf.safaricombusiness.co.ke` |
| DMARC | none found |

## HostAfrica HMailPlus settings

| | Server | Port | Security |
|---|---|---|---|
| Incoming (IMAP) | `imap.hmailplus.com` | 993 | SSL/TLS |
| Outgoing (SMTP) | `smtp.hmailplus.com` | 587 | STARTTLS |
| Webmail | https://webmail.hmailplus.com | | |

The username is the full email address. HostAfrica doesn't document port 465 or POP3.

## Steps

1. **Mailboxes.** Only `info@` moves (done 2026-12-11: 30 messages copied with imapsync from the droplet). `admin@` is dropped, and the ERP now uses only `info@`, including for the Owner alert emails.
2. **Order HMailPlus Core** (10 GB): one per mailbox, billed per user. Workspace adds Drive and Office-style documents; it isn't needed for mail.
3. **Create the same addresses** in HMailPlus, with new passwords.
4. **Ask HostAfrica support** for:
   - the MX record values;
   - the SPF include;
   - the DKIM record.

   Their help pages don't list them for DNS hosted elsewhere.
5. **Lower the TTL** of the MX, `mail` and SPF records in DigitalOcean to 300, a day before the switch.
6. **Check the droplet can reach the new servers.** DigitalOcean blocks outbound SMTP ports on some accounts. Run this on the droplet:
   ```bash
   nc -vz -w 5 smtp.hmailplus.com 587; nc -vz -w 5 imap.hmailplus.com 993
   ```
   If 587 fails, open a DigitalOcean support ticket to unblock it **before** switching. Otherwise the ERP can't send.
7. **Copy the existing mail**, before the switch. Use HMailPlus's migration tool, or `imapsync` from the Safaricom IMAP server to `imap.hmailplus.com`. Sent and archive folders included.
8. **Switch DNS** (in DigitalOcean), in the evening:
   - delete the four Safaricom MX records and add HostAfrica's;
   - replace the SPF TXT with HostAfrica's (one SPF record only);
   - add the DKIM TXT;
   - add DMARC: `_dmarc` TXT `v=DMARC1; p=none; rua=mailto:info@fairywren.co.ke`;
   - point `mail` at HostAfrica, or delete it once nothing uses it.
9. **Update the API settings** (remove `MAIL_PASSWORD`; it is no longer used) on the droplet (`/var/www/fairywren-api/.env`). This needs the deployed `MAIL_IMAP_HOST`/`MAIL_SMTP_HOST` support.
   ```
   MAIL_IMAP_HOST=imap.hmailplus.com
   MAIL_SMTP_HOST=smtp.hmailplus.com
   MAIL_SMTP_PORT=587
   MAIL_INFO_PASSWORD=<new info@ password>
   ```
   Then run `pm2 restart fairywren-api --update-env`.
10. **Test:**
    - the ERP mail page reads both inboxes;
    - send from the ERP to a Gmail address: it isn't in spam, and "Show original" shows SPF and DKIM as PASS;
    - send from Gmail to `info@`: it arrives in HMailPlus.
11. **Run the mail copy again** the next morning, to pick up anything that reached Safaricom while DNS was changing.
12. **Reconnect phones and Outlook** with the settings above.
13. **Cancel Safaricom mail** after a week with nothing new arriving there.
