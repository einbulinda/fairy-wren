import api from "@/api";

/** Customer profiles and credit, for opening bills at the POS. */
export const CustomersService = {
  /** Profiles whose name or alias matches what is being typed. */
  lookup: (q, signal) =>
    api.get("/customers/lookup", { params: { q }, signal }).then((r) => r.data.data || []),

  /** Credit for a typed name when it belongs to exactly one profile, else null. */
  creditCheck: (name, signal) =>
    api.get("/customers/credit-check", { params: { name }, signal }).then((r) => r.data.data || null),

  /** Credit profile of a picked customer. */
  credit: (id, signal) => api.get(`/customers/${id}/credit`, { signal }).then((r) => r.data.data),
};
