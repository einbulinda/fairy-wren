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

// Lapses: restore a revoked limit; payroll recoveries (Owners)
router.post("/users/:id/restore-limit", requireRole("owner"), controller.restoreLimit);
router.get("/recoveries", requireRole("owner"), controller.listRecoveries);
router.get("/recoveries/count", requireRole("owner"), controller.countRecoveries);
// :action = confirm | deducted | cancel (checked by the service)
router.post("/recoveries/:id/:action", requireRole("owner"), controller.decideRecovery);

module.exports = router;
