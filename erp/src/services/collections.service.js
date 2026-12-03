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
