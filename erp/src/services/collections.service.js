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
