const pool = require("../../config/db");

/**
 * Generic helper to call a PostgreSQL function safely
 * @param {string} funcName - The name of the function to call
 * @param {Array} params - Positional parameters for the function
 * @returns {Promise<any>} The result rows from the function call
 * @throws {Error} If the query fails
 */
const callFunc = async (funcName, params = []) => {
  const placeholders = params.map((_, i) => `$${i + 1}`).join(", ");
  const sql = `SELECT * FROM ${funcName}(${placeholders})`;
  const { rows } = await pool.query(sql, params);

  // PostgreSQL names the output column after the function when it returns a
  // scalar or JSONB value (not a TABLE). Unwrap that single cell so callers
  // get the value directly — matching the behaviour of supabase.rpc().
  if (
    rows.length === 1 &&
    Object.keys(rows[0]).length === 1 &&
    rows[0][funcName] !== undefined
  ) {
    return rows[0][funcName];
  }

  return rows;
};

/**
 * Repository class for reports data access
 */
class ReportsRepository {
  async getBalanceSheet(asOfDate) {
    return callFunc("rpc_balance_sheet", [asOfDate]);
  }

  async getNetIncome(asOfDate) {
    return callFunc("rpc_net_income", [asOfDate]);
  }

  async getIncomeStatement(startDate, endDate) {
    return callFunc("rpc_income_statement", [startDate, endDate]);
  }

  async getTrialBalance(startDate, endDate) {
    return callFunc("rpc_trial_balance", [startDate, endDate]);
  }

  async getCashFlowData(startDate, endDate) {
    return callFunc("rpc_cash_flow_data", [startDate, endDate]);
  }

  async getEquityChanges(startDate, endDate) {
    return callFunc("rpc_equity_changes", [startDate, endDate]);
  }

  async getZReport(date) {
    return callFunc("rpc_z_report", [date]);
  }
}

module.exports = new ReportsRepository();
