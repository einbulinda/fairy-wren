import api from "@/api";
import normalizeError from "@/utils/errorFormatter";

/** Daily collection checkpoint (API: /collections/checkpoint). */
export const CollectionsService = {
  // GET → { state, required, blocking, mode, businessDate, previousDay, myBills, position, checkpoint, … }
  async status() {
    try {
      const { data } = await api.get("/collections/checkpoint");
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error loading today's checkpoint.");
    }
  },

  // POST { plans: [{ billId, reason, promisedDate }], partial? } → the new status.
  // partial (trial only): bills with nothing typed are left for later.
  async submit(plans, { partial = false } = {}) {
    try {
      const { data } = await api.post("/collections/checkpoint", { plans, partial });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error submitting the collection plan.");
    }
  },
};
