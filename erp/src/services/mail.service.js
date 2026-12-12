import api from "@/api";

export const fetchMailboxes = async () => {
  const { data } = await api.get("/mail/mailboxes");
  return data.data ?? data;
};

/** Unread messages in the inbox, for the header badge. */
export const fetchUnreadCount = async () => {
  const { data } = await api.get("/mail/unread-count");
  return data.data?.unread ?? 0;
};

export const fetchInbox  = async (params = {}) => { const { data } = await api.get("/mail/inbox",  { params }); return data.data ?? data; };
export const fetchSent   = async (params = {}) => { const { data } = await api.get("/mail/sent",   { params }); return data.data ?? data; };
export const fetchDrafts = async (params = {}) => { const { data } = await api.get("/mail/drafts", { params }); return data.data ?? data; };

export const fetchMessage = async (uid, folder = "INBOX", mailbox = "info") => {
  const { data } = await api.get(`/mail/${uid}`, { params: { folder, mailbox } });
  return data.data ?? data;
};

export const markRead = async (uid, seen = true, mailbox = "info") => {
  await api.patch(`/mail/${uid}/read`, { seen, mailbox });
};

export const deleteMessage = async (uid, folder = "INBOX", mailbox = "info") => {
  await api.delete(`/mail/${uid}`, { params: { folder, mailbox } });
};

export const downloadAttachment = async (uid, index, filename, folder = "INBOX", mailbox = "info") => {
  const response = await api.get(`/mail/${uid}/attachments/${index}`, {
    params: { folder, mailbox },
    responseType: "blob",
  });
  const url = URL.createObjectURL(response.data);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

export const saveDraft = async (payload) => {
  const { data } = await api.post("/mail/drafts", payload);
  return data.data ?? data;
};

export const sendMail = async ({ to, cc, subject, text, files = [], mailbox = "info" }) => {
  const fd = new FormData();
  fd.append("to", to);
  fd.append("subject", subject);
  fd.append("text", text || "");
  fd.append("mailbox", mailbox);
  if (cc) fd.append("cc", cc);
  files.forEach((f) => fd.append("attachments", f));
  const { data } = await api.post("/mail/send", fd, {
    // multipart header required: with the client's default JSON header axios
    // serialises FormData to JSON and the attachments are silently dropped.
    headers: { "Content-Type": "multipart/form-data" },
    // Uploading attachments + handing off to the mail server takes longer than
    // the client's default 15 s.
    timeout: 3 * 60 * 1000,
  });
  return data.data ?? data;
};
