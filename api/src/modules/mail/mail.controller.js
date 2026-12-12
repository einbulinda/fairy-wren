const imap = require("./mail.imap");
const smtp = require("./mail.smtp");
const { getUnread, clearUnread } = require("./mail.unread");
const { respond } = require("../../utils/common");
const { MAILBOXES, DEFAULT_MAILBOX } = require("./mail.config");

const mb = (req) => {
  const id = req.query.mailbox || req.body?.mailbox || DEFAULT_MAILBOX;
  return MAILBOXES[id] ? id : DEFAULT_MAILBOX;
};

exports.listMailboxes = (_req, res) => {
  const list = Object.entries(MAILBOXES).map(([id, m]) => ({ id, label: m.label, user: m.user() }));
  respond(res, 200, list);
};

exports.listInbox = async (req, res, next) => {
  try {
    const data = await imap.listInbox({ page: Math.max(1, +req.query.page || 1), limit: Math.min(100, +req.query.limit || 50), mailbox: mb(req) });
    res.set("Cache-Control", "private, max-age=10");
    respond(res, 200, data);
  } catch (err) { next(err); }
};

/** GET /mail/unread-count → { unread } for the header badge. */
exports.unreadCount = async (req, res, next) => {
  try {
    const unread = await getUnread(mb(req));
    res.set("Cache-Control", "no-store");
    respond(res, 200, { unread });
  } catch (err) { next(err); }
};

exports.listSent = async (req, res, next) => {
  try {
    const data = await imap.listSent({ page: Math.max(1, +req.query.page || 1), limit: Math.min(100, +req.query.limit || 50), mailbox: mb(req) });
    res.set("Cache-Control", "private, max-age=15");
    respond(res, 200, data);
  } catch (err) { next(err); }
};

exports.listDrafts = async (req, res, next) => {
  try {
    const data = await imap.listDrafts({ page: Math.max(1, +req.query.page || 1), limit: Math.min(100, +req.query.limit || 50), mailbox: mb(req) });
    res.set("Cache-Control", "private, max-age=10");
    respond(res, 200, data);
  } catch (err) { next(err); }
};

exports.getMessage = async (req, res, next) => {
  try {
    const uid = parseInt(req.params.uid);
    const folder = req.query.folder || "INBOX";
    if (!uid) return res.status(400).json({ success: false, message: "Invalid UID" });
    const msg = await imap.getMessage(uid, folder, mb(req));
    clearUnread(mb(req)); // opening a message marks it read
    if (!msg) return res.status(404).json({ success: false, message: "Message not found" });
    respond(res, 200, msg);
  } catch (err) { next(err); }
};

exports.setRead = async (req, res, next) => {
  try {
    const uid = parseInt(req.params.uid);
    const seen = req.body.seen !== false;
    await imap.setRead(uid, seen, "INBOX", mb(req));
    clearUnread(mb(req));
    res.status(204).send();
  } catch (err) { next(err); }
};

exports.deleteMessage = async (req, res, next) => {
  try {
    const uid = parseInt(req.params.uid);
    const folder = req.query.folder || "INBOX";
    await imap.deleteMessage(uid, folder, mb(req));
    clearUnread(mb(req));
    res.status(204).send();
  } catch (err) { next(err); }
};

exports.downloadAttachment = async (req, res, next) => {
  try {
    const uid    = parseInt(req.params.uid);
    const index  = parseInt(req.params.index);
    const folder = req.query.folder || "INBOX";
    if (isNaN(uid) || isNaN(index)) return res.status(400).json({ success: false, message: "Invalid params" });
    const att = await imap.getAttachment(uid, index, folder, mb(req));
    if (!att) return res.status(404).json({ success: false, message: "Attachment not found" });
    const safe = att.filename.replace(/[^\w.\-]/g, "_");
    res.set("Content-Type", att.contentType);
    res.set("Content-Disposition", `attachment; filename="${safe}"`);
    res.set("Content-Length", att.content.length);
    res.send(att.content);
  } catch (err) { next(err); }
};

exports.saveDraft = async (req, res, next) => {
  try {
    const { uid, to, cc, subject, text } = req.body;
    await imap.saveDraft({ uid: uid ? parseInt(uid) : null, to, cc, subject, text, mailbox: mb(req) });
    respond(res, 200, { saved: true });
  } catch (err) { next(err); }
};

exports.sendMail = async (req, res, next) => {
  try {
    const { to, cc, subject, text, html, replyTo } = req.body;
    if (!to || !subject || (!text && !html)) {
      return res.status(400).json({ success: false, message: "to, subject, and body are required" });
    }
    const attachments = (req.files || []).map((f) => ({
      filename: f.originalname,
      content: f.buffer,
      contentType: f.mimetype,
    }));
    const result = await smtp.sendMail({ to, cc, subject, text, html, replyTo, attachments, mailbox: mb(req) });
    respond(res, 200, result);
  } catch (err) { next(mapSmtpError(err)); }
};

/**
 * Turn nodemailer failures into clear, mapped errors (see error.map.js) and
 * keep the technical detail for the logs.
 */
function mapSmtpError(err) {
  const code = err?.code;
  let mapped = null;
  if (["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS", "ECONNREFUSED"].includes(code)) {
    mapped = "MAIL_SERVER_UNREACHABLE";
  } else if (code === "EAUTH") {
    mapped = "MAIL_AUTH_FAILED";
  } else if (code === "EMESSAGE" || code === "EENVELOPE" || err?.responseCode === 552) {
    mapped = "MAIL_REJECTED";
  }
  if (!mapped) return err;
  const e = new Error(mapped);
  e.details = [err.response || err.message].filter(Boolean);
  return e;
}
