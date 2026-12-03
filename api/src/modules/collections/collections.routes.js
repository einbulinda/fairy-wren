const express = require("express");
const controller = require("./collections.controller");
const { requireRole } = require("../../middleware/rbac.middleware");

/**
 * Daily collection checkpoint (POS). Any signed-in user; the service decides
 * whether it applies (Owners are exempt).
 */
const router = express.Router();

router.get("/checkpoint", controller.getStatus);
router.post("/checkpoint", controller.submit);

// Owners (ERP → Approvals)
router.get("/approvals", requireRole("owner"), controller.listApprovals);
router.get("/approvals/count", requireRole("owner"), controller.countPending);
router.post("/checkpoints/:id/decision", requireRole("owner"), controller.decide);

module.exports = router;
