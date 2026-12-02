/**
 * Email to the business Owners (collection checkpoint notifications).
 *
 * Recipients: every active user with role "owner" and an email address
 * (ERP → User Management). Sent from the admin@ mailbox, so a copy lands in
 * its Sent folder as a record of every alert.
 */
const pool = require("../config/db");
const smtp = require("../modules/mail/mail.smtp");
const logger = require("./logger");

const MAILBOX = "admin";

/** { withEmail: [{id,name,email}], withoutEmail: [{id,name}] } for active Owners. */
async function ownerRecipients() {
  const { rows } = await pool.query(
    `SELECT id, name, email FROM profiles WHERE role = 'owner' AND active ORDER BY name`,
  );
  return {
    withEmail: rows.filter((r) => r.email),
    withoutEmail: rows.filter((r) => !r.email).map(({ id, name }) => ({ id, name })),
  };
}

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Plain branded wrapper; `lines` are paragraphs (text, escaped). */
function renderHtml({ heading, lines = [], actionUrl, actionLabel }) {
  const paras = lines.map((l) => `<p style="margin:0 0 12px">${escapeHtml(l)}</p>`).join("");
  const button = actionUrl
    ? `<p style="margin:20px 0"><a href="${escapeHtml(actionUrl)}" style="background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(actionLabel || "Open in ERP")}</a></p>`
    : "";
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1f2937;max-width:560px">
<h2 style="margin:0 0 16px;font-size:18px">${escapeHtml(heading)}</h2>${paras}${button}
<p style="margin:24px 0 0;font-size:12px;color:#6b7280">Fairy Wren ERP · automatic notification</p></div>`;
}

/**
 * Send one email to all Owners with an address.
 * Never throws: returns { sent, to, missing, error? } so callers (approvals,
 * lapses) are not blocked by mail problems; failures are logged.
 */
async function sendToOwners({ subject, heading, lines, actionUrl, actionLabel }) {
  const { withEmail, withoutEmail } = await ownerRecipients();
  const to = withEmail.map((o) => o.email);
  const missing = withoutEmail.map((o) => o.name);

  if (to.length === 0) {
    logger.warn({ message: "OWNER_MAIL_NO_RECIPIENTS", subject, missing });
    return { sent: false, to, missing, error: "No Owner has an email address" };
  }

  const text = [heading, "", ...(lines || []), ...(actionUrl ? ["", actionUrl] : [])].join("\n");
  try {
    await smtp.sendMail({
      to: to.join(", "),
      subject,
      text,
      html: renderHtml({ heading, lines, actionUrl, actionLabel }),
      mailbox: MAILBOX,
    });
    return { sent: true, to, missing };
  } catch (err) {
    logger.error({ message: "OWNER_MAIL_FAILED", subject, error: err.message });
    return { sent: false, to, missing, error: err.message };
  }
}

/** ERP link for a page path, e.g. erpUrl("/approvals"). */
const erpUrl = (path) => `${(process.env.ERP_URL || "https://erp.fairywren.co.ke").replace(/\/+$/, "")}${path}`;

module.exports = { ownerRecipients, sendToOwners, erpUrl };
