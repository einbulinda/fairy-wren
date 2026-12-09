import api from "@/api";

// Monthly targets, edited in Settings. The dashboard reads the business
// target through /reports/executive.

// ==========================================
// BUSINESS TARGETS
// ==========================================

/**
 * Create or update a month's business target
 */
export const saveBusinessTarget = async (targetData) => {
  const { year, month, ...data } = targetData;
  const { data: response } = await api.post('/targets/business', {
    year,
    month,
    ...data,
    auto_generated: false
  });
  return response.data;
};

/**
 * Get all targets for a year
 */
export const fetchYearlyTargets = async (year) => {
  const { data } = await api.get(`/targets/business/year/${year}`);
  return data.data;
};

/**
 * Bulk update targets for a year
 */
export const bulkUpdateTargets = async (year, targets) => {
  const { data } = await api.post(`/targets/business/bulk/${year}`, { targets });
  return data.data;
};

// ==========================================
// STAFF TARGETS
// ==========================================

/**
 * Get all staff targets for a month
 */
export const fetchAllUserTargets = async (year, month) => {
  const { data } = await api.get(`/targets/users/${year}/${month}`);
  return data.data;
};

/**
 * Bulk update staff targets
 */
export const bulkUpdateUserTargets = async (year, month, targets) => {
  const { data } = await api.post(`/targets/users/bulk/${year}/${month}`, { targets });
  return data.data;
};
