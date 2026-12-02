import api from "@/api";

export const fetchSettings = async () => {
  const { data } = await api.get("/settings");
  return data.data;
};

export const updateSettings = async (payload) => {
  const { data } = await api.put("/settings", payload);
  return data.data;
};

/** GET /settings/owner-recipients → { withEmail: [{id,name,email}], withoutEmail: [{id,name}] } */
export const fetchOwnerRecipients = async () => {
  const { data } = await api.get("/settings/owner-recipients");
  return data.data;
};

/** POST /settings/test-owner-email → { sent, to, missing, error? } */
export const sendOwnerTestEmail = async () => {
  const { data } = await api.post("/settings/test-owner-email");
  return data.data;
};
