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

// Management checkpoint (ERP → Collections): Owners, admins or manage_collections,
// checked by the service.
router.get("/management", controller.listManagement);
router.get("/management/bills/:id/contact", controller.suggestContact);
router.put("/management/bills", controller.assignCollections); // { billIds, ...details }: a customer's bills together
router.put("/management/bills/:id", controller.assignCollection);
router.post("/management/bills/:id/release", controller.releaseCollection);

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

// Debts, bad debts and reports (Owners; ERP → Pending Bills)
router.get("/debts", requireRole("owner"), controller.getDebts);
router.get("/debts/departed", requireRole("owner"), controller.getDepartedSummary);
router.post("/bills/:id/write-off", requireRole("owner"), controller.writeOff);
router.get("/write-offs", requireRole("owner"), controller.listWriteOffs);
router.get("/reports/promises", requireRole("owner"), controller.getPromiseReport);
router.get("/reports/checkpoints", requireRole("owner"), controller.getCheckpointLog);

module.exports = router;
