const imap = require("./mail.imap");

/**
 * Unread count for the ERP header badge. Every open ERP polls it, so the mail
 * server is asked at most once per TTL per mailbox, whoever is asking.
 */
const TTL_MS = 30 * 1000;
const cache = new Map(); // mailbox -> { promise, at }

exports.getUnread = (mailbox) => {
  const hit = cache.get(mailbox);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;

  const entry = { at: Date.now(), promise: imap.countUnread(mailbox) };
  cache.set(mailbox, entry);
  // A failure is not kept: the next request tries again
  entry.promise.catch(() => {
    if (cache.get(mailbox) === entry) cache.delete(mailbox);
  });
  return entry.promise;
};

/** Call after a message is read, marked or deleted. */
exports.clearUnread = (mailbox) => cache.delete(mailbox);
