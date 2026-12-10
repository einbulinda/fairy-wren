import api from "@/api";

/** GET /collections/approvals?status=pending|approved|rejected|auto (Owners) */
export const fetchCollectionApprovals = async (status = "pending") => {
  const { data } = await api.get("/collections/approvals", { params: { status } });
  return data.data;
};

/** GET /collections/approvals/count → { pending } */
export const fetchCollectionPendingCount = async () => {
  const { data } = await api.get("/collections/approvals/count");
  return data.data;
};

/**
 * POST /collections/checkpoints/:id/decision
 * { decision: "approve" | "reject", note?, plans?: { [planId]: "approve" | "reject" } }
 */
export const decideCheckpoint = async ({ id, ...body }) => {
  const { data } = await api.post(`/collections/checkpoints/${id}/decision`, body);
  return data.data;
};

/** GET /collections/recoveries?status=proposed|confirmed|deducted|cancelled */
export const fetchRecoveries = async (status = "proposed") => {
  const { data } = await api.get("/collections/recoveries", { params: { status } });
  return data.data;
};

/** GET /collections/recoveries/count → { proposed } */
export const fetchRecoveriesCount = async () => {
  const { data } = await api.get("/collections/recoveries/count");
  return data.data;
};

/** POST /collections/recoveries/:id/{confirm|deducted|cancel} { note?, payrollPeriod? } */
export const decideRecovery = async ({ id, action, ...body }) => {
  const { data } = await api.post(`/collections/recoveries/${id}/${action}`, body);
  return data.data;
};

/** POST /collections/users/:id/restore-limit { note, creditLimit? } → { user, uncoveredLapsed } */
export const restoreCreditLimit = async ({ id, ...body }) => {
  const { data } = await api.post(`/collections/users/${id}/restore-limit`, body);
  return data.data;
};

/* ── Staff debts, bad debts, reports (Owners) ── */

/** GET /collections/debts → { today, totals, departed, staff } */
export const fetchDebts = async () => {
  const { data } = await api.get("/collections/debts");
  return data.data;
};

/** GET /collections/debts/departed → { owed, bills, staff } */
export const fetchDepartedDebts = async () => {
  const { data } = await api.get("/collections/debts/departed");
  return data.data;
};

/** POST /collections/bills/:id/write-off { reason } */
export const writeOffBill = async ({ billId, reason }) => {
  const { data } = await api.post(`/collections/bills/${billId}/write-off`, { reason });
  return data.data;
};

/** GET /collections/write-offs?from&to → { from, to, total, items } */
export const fetchWriteOffs = async (range = {}) => {
  const { data } = await api.get("/collections/write-offs", { params: range });
  return data.data;
};

/** GET /collections/reports/promises?from&to → { from, to, today, totals, staff } */
export const fetchPromiseReport = async (range = {}) => {
  const { data } = await api.get("/collections/reports/promises", { params: range });
  return data.data;
};

/** GET /collections/reports/checkpoints?from&to → { from, to, items } */
export const fetchCheckpointLog = async (range = {}) => {
  const { data } = await api.get("/collections/reports/checkpoints", { params: range });
  return data.data;
};

/* ── Management checkpoint (ERP → Collections) ── */

/** GET /collections/management → { today, maxDueDate, staff, totals, bills } */
export const fetchManagementBills = async () => {
  const { data } = await api.get("/collections/management");
  return data.data;
};

/** GET /collections/management/bills/:id/contact → { contact, source } | { contact: null } */
export const fetchSuggestedContact = async (billId) => {
  const { data } = await api.get(`/collections/management/bills/${billId}/contact`);
  return data.data;
};

/** PUT /collections/management/bills/:id { responsibleProfileId? | responsibleName?, customerContact?, remarks, dueDate } */
export const saveCollectionDetails = async ({ billId, ...body }) => {
  const { data } = await api.put(`/collections/management/bills/${billId}`, body);
  return data.data;
};

/** PUT /collections/management/bills { billIds, ...details }: one set of details for several bills */
export const saveGroupCollectionDetails = async (body) => {
  const { data } = await api.put("/collections/management/bills", body);
  return data.data;
};

/** POST /collections/management/bills/:id/release { note? }: back to the staff member's checkpoint */
export const releaseCollection = async ({ billId, note }) => {
  const { data } = await api.post(`/collections/management/bills/${billId}/release`, { note });
  return data.data;
};
