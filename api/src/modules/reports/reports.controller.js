const reportsService = require("./reports.service");
const executiveService = require("./executive.service");

/**
 * Controller class for reports endpoints
 */
class ReportsController {
  /**
   * Extract and validate date range from request query parameters
   * @param {Object} req - Express request object
   * @returns {Object} Object containing startDate and endDate
   * @throws {Error} If dates are missing or invalid
   */
  extractDateRange(req) {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      const err = new Error("startDate and endDate query parameters are required");
      err.status = 400;
      throw err;
    }

    return { startDate, endDate };
  }

  /**
   * Handle errors and send appropriate HTTP responses
   * @param {Error} err - Error object
   * @param {Object} res - Express response object
   * @param {Function} next - Express next function
   */
  handleError(err, res, next) {
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        status: err.status,
      });
    }

    // Log unexpected errors
    console.error("Reports Controller Error:", err);
    next(err);
  }

  /**
   * Executive dashboard for a month (default: the current one)
   * GET /api/reports/executive?month=YYYY-MM
   */
  async getExecutive(req, res, next) {
    try {
      const data = await executiveService.getExecutive(req.query);
      res.status(200).json({ data, success: true, meta: { month: data.month } });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getIncomeStatement(req, res, next) {
    try {
      const { startDate, endDate } = this.extractDateRange(req);
      const data = await reportsService.getIncomeStatement(startDate, endDate);
      res.status(200).json({
        data,
        success: true,
        meta: { startDate, endDate },
      });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getTrialBalance(req, res, next) {
    try {
      const { startDate, endDate } = this.extractDateRange(req);
      const data = await reportsService.getTrialBalance(startDate, endDate);
      res.status(200).json({
        data,
        success: true,
        meta: { startDate, endDate },
      });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getCashFlowStatement(req, res, next) {
    try {
      const { startDate, endDate } = this.extractDateRange(req);
      const data = await reportsService.getCashFlowStatement(startDate, endDate);
      res.status(200).json({
        data,
        success: true,
        meta: { startDate, endDate },
      });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getEquityChanges(req, res, next) {
    try {
      const { startDate, endDate } = this.extractDateRange(req);
      const data = await reportsService.getEquityChanges(startDate, endDate);
      res.status(200).json({
        data,
        success: true,
        meta: { startDate, endDate },
      });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getBalanceSheet(req, res, next) {
    try {
      const { asOfDate } = req.query;
      if (!asOfDate) {
        const err = new Error("asOfDate query parameter is required");
        err.status = 400;
        throw err;
      }
      const data = await reportsService.getBalanceSheet(asOfDate);
      res.status(200).json({
        data,
        success: true,
        meta: { asOfDate },
      });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }

  async getZReport(req, res, next) {
    try {
      const { date } = req.query;
      if (!date) {
        const err = new Error("date query parameter is required");
        err.status = 400;
        throw err;
      }
      const data = await reportsService.getZReport(date);
      res.status(200).json({ data, success: true, meta: { date } });
    } catch (err) {
      this.handleError(err, res, next);
    }
  }
}

module.exports = new ReportsController();
