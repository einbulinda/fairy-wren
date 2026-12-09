const reportsRepository = require("./reports.repository");
const mpesaService = require("../mpesa/mpesa.service");

/**
 * Service class for reports business logic
 */
class ReportsService {
  /**
   * Validate date range
   * @param {Date|string} startDate - Start date
   * @param {Date|string} endDate - End date
   * @throws {Error} If dates are invalid
   */
  validateDateRange(startDate, endDate) {
    if (!startDate || !endDate) {
      throw new Error("Start date and end date are required");
    }

    const start = new Date(startDate);
    const end = new Date(endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new Error("Invalid date format");
    }

    if (start > end) {
      throw new Error("Start date cannot be after end date");
    }

    // Prevent excessively large date ranges (e.g., more than 1 year)
    const daysDiff = (end - start) / (1000 * 60 * 60 * 24);
    if (daysDiff > 365) {
      throw new Error("Date range cannot exceed 1 year");
    }
  }

  validateDate(date) {
    if (!date) throw new Error("Date is required");
    const d = new Date(date);
    if (isNaN(d.getTime())) throw new Error("Invalid date format");
  }

  async getIncomeStatement(startDate, endDate) {
    this.validateDateRange(startDate, endDate);
    const accounts = await reportsRepository.getIncomeStatement(
      startDate,
      endDate
    );
    return { accounts: accounts || [] };
  }

  async getTrialBalance(startDate, endDate) {
    this.validateDateRange(startDate, endDate);
    const accounts = await reportsRepository.getTrialBalance(
      startDate,
      endDate
    );
    return { accounts: accounts || [] };
  }

  async getBalanceSheet(asOfDate) {
    this.validateDate(asOfDate);
    const [accounts, netIncome] = await Promise.all([
      reportsRepository.getBalanceSheet(asOfDate),
      reportsRepository.getNetIncome(asOfDate),
    ]);
    return { accounts: accounts || [], netIncome: netIncome || 0 };
  }

  async getCashFlowStatement(startDate, endDate) {
    this.validateDateRange(startDate, endDate);
    const [accounts, incomeAccounts] = await Promise.all([
      reportsRepository.getCashFlowData(startDate, endDate),
      reportsRepository.getIncomeStatement(startDate, endDate),
    ]);

    // Compute net income from income statement accounts (exclude computed rows)
    const netIncome = (incomeAccounts || [])
      .filter((a) => !a.is_computed)
      .reduce((sum, a) => {
        if (a.account_class === "income") return sum + Number(a.balance);
        return sum - Number(a.balance);
      }, 0);

    return { accounts: accounts || [], netIncome };
  }
  async getZReport(date) {
    this.validateDate(date);
    const [data, mpesa] = await Promise.all([
      reportsRepository.getZReport(date),
      // M-Pesa section is best-effort: the Z-report must still load without it.
      mpesaService.getDaySummary(date).catch((err) => {
        console.error("[ReportsService] M-Pesa Z-report section failed:", err.message);
        return null;
      }),
    ]);
    return { ...(data || {}), mpesa };
  }

  async getEquityChanges(startDate, endDate) {
    this.validateDateRange(startDate, endDate);

    const dayBefore = new Date(startDate);
    dayBefore.setDate(dayBefore.getDate() - 1);
    const openingDate = dayBefore.toISOString().split("T")[0];

    const [accounts, openingNetIncome, closingNetIncome] = await Promise.all([
      reportsRepository.getEquityChanges(startDate, endDate),
      reportsRepository.getNetIncome(openingDate),
      reportsRepository.getNetIncome(endDate),
    ]);

    return {
      accounts: accounts || [],
      openingNetIncome: openingNetIncome || 0,
      closingNetIncome: closingNetIncome || 0,
    };
  }
}

module.exports = new ReportsService();
