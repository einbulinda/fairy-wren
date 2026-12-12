import api from "@/api";

// Business settings (ERP → Settings). Cached for 5 minutes per session.
const TTL_MS = 5 * 60 * 1000;
let cached = { value: {}, at: 0 };
let inflight = null;

/** Last settings loaded this session ({} before the first load). */
export const getCachedSettings = () => cached.value;

/** Never rejects: keeps the last known settings when the API can't be reached. */
export const loadSettings = () => {
  if (Date.now() - cached.at < TTL_MS) return Promise.resolve(cached.value);
  if (!inflight) {
    inflight = api
      .get("/settings")
      .then(({ data }) => {
        cached = { value: data?.data ?? {}, at: Date.now() };
        return cached.value;
      })
      .catch(() => cached.value)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
};
