import api from "@/api";

/** GET /bills/transfers?status=pending|accepted|approved|rejected|cancelled (Owners only) */
export const fetchBillTransfers = async (status = "pending") => {
  const { data } = await api.get("/bills/transfers", { params: { status } });
  return data.data;
};

/** POST /bills/transfers/:id/approve { note? } */
export const approveBillTransfer = async ({ id, note }) => {
  const { data } = await api.post(`/bills/transfers/${id}/approve`, { note });
  return data.data;
};

/** POST /bills/transfers/:id/reject { note } (a reason is required) */
export const rejectBillTransfer = async ({ id, note }) => {
  const { data } = await api.post(`/bills/transfers/${id}/reject`, { note });
  return data.data;
};
