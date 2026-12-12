export const DEFAULT_RECEIPT_MESSAGE = "Thank you for your visit!";

/** Nairobi wall-clock time as YYYY-MM-DDTHH:MM, the format the settings use. */
const nairobiMinute = (date) =>
  date.toLocaleString("sv-SE", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).replace(" ", "T");

/**
 * Receipt footer message (ERP → Settings → Organisation → Receipt message).
 * The special message applies from receipt_message_from to receipt_message_to,
 * both inclusive; an empty bound is open. Otherwise the default is used.
 */
export const receiptMessage = (settings = {}, date = new Date()) => {
  const { receipt_message: message, receipt_message_from: from, receipt_message_to: to } = settings;
  if (!message) return DEFAULT_RECEIPT_MESSAGE;
  const now = nairobiMinute(date);
  if ((from && now < from) || (to && now > to)) return DEFAULT_RECEIPT_MESSAGE;
  return message;
};
