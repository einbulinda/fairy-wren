const express = require("express");
const router = express.Router();
const reportsController = require("./reports.controller");
const { requirePermission } = require("../../middleware/rbac.middleware");

/**
 * Reports Routes
 * Base path: /reports
 *
 * Permission tiers:
 *   z_report      — daily sales summary (bartender, owner; owner-grantable)
 *   view_reports  — all other reports (owner only by default; owner-grantable)
 */

// Executive dashboard: where the business stands this month and what needs attention
router.get("/executive", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getExecutive(req, res, next)
);

// Financial statement endpoints
router.get("/balance-sheet", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getBalanceSheet(req, res, next)
);
router.get("/income-statement", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getIncomeStatement(req, res, next)
);
router.get("/trial-balance", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getTrialBalance(req, res, next)
);
router.get("/cash-flow", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getCashFlowStatement(req, res, next)
);
router.get("/equity-changes", requirePermission("view_reports"), (req, res, next) =>
  reportsController.getEquityChanges(req, res, next)
);

// Z-Report (daily sales summary)
router.get("/z-report", requirePermission("z_report"), (req, res, next) =>
  reportsController.getZReport(req, res, next)
);

module.exports = router;
