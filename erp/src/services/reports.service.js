import api from "@/api";

// ==========================================
// EXECUTIVE DASHBOARD ("Business pulse")
// ==========================================

/** Where the business stands for a month (YYYY-MM, default current) and what needs attention. */
export const fetchExecutive = async (month) => {
  const { data } = await api.get("/reports/executive", { params: month ? { month } : {} });
  return data.data;
};

// ==========================================
// OTHER REPORTS (unchanged)
// ==========================================

export const fetchPerformanceComparisons = async (startDate, endDate) => {
  const { data } = await api.get("/reports/performance-comparisons", {
    params: { startDate, endDate },
  });
  return data.data;
};

export const fetchBalanceSheet = async (asOfDate) => {
  const { data } = await api.get("/reports/balance-sheet", {
    params: { asOfDate },
  });
  return data.data;
};

export const fetchIncomeStatement = async (startDate, endDate) => {
  const { data } = await api.get("/reports/income-statement", {
    params: { startDate, endDate },
  });
  return data.data;
};

export const fetchTrialBalance = async (startDate, endDate) => {
  const { data } = await api.get("/reports/trial-balance", {
    params: { startDate, endDate },
  });
  return data.data;
};

export const fetchCashFlowStatement = async (startDate, endDate) => {
  const { data } = await api.get("/reports/cash-flow", {
    params: { startDate, endDate },
  });
  return data.data;
};

export const fetchEquityChanges = async (startDate, endDate) => {
  const { data } = await api.get("/reports/equity-changes", {
    params: { startDate, endDate },
  });
  return data.data;
};

export const fetchZReport = async (date) => {
  const { data } = await api.get("/reports/z-report", {
    params: { date },
  });
  return data.data;
};
