const express = require("express");
const controller = require("./bills.controller");
const { requirePermission, requireRole } = require("../../middleware/rbac.middleware");

const router = express.Router();

// Bills
router.get("/", controller.listBills);
router.get("/my-stats", controller.getMyStats);
// POS "Open Bills": still-open bills carried forward / opened in a date range
router.get("/open-summary", requirePermission("pos_access"), controller.getOpenBillsSummary);

// Bill ownership (the waiter holding the table carries the bill's debt).
// Transfers become final when the new owner accepts with their PIN or an
// Owner approves in ERP, whichever comes first.
router.get("/owners", requirePermission("pos_access"), controller.listBillOwners);
router.get("/transfers", requireRole("owner"), controller.listOwnerTransfers);
router.post("/transfers/:transferId/accept", requirePermission("pos_access"), controller.acceptOwnerTransfer);
router.post("/transfers/:transferId/approve", requireRole("owner"), controller.approveOwnerTransfer);
router.post("/transfers/:transferId/reject", requireRole("owner"), controller.rejectOwnerTransfer);
router.post("/transfers/:transferId/cancel", requirePermission("pos_access"), controller.cancelOwnerTransfer);
router.post("/:id/transfer", requirePermission("pos_access"), controller.requestOwnerTransfer);
router.post("/", requirePermission("pos_access"), controller.createBill);
router.get("/:id", controller.getBill);

// Bill lifecycle — status changes and voids require payment approval rights
router.patch("/:id/status", requirePermission("approve_payments"), controller.updateBillStatus);
router.delete("/:id", requirePermission("approve_payments"), controller.voidBill);

// Rounds (POS ordering waves)
router.post("/:id/rounds", requirePermission("pos_access"), controller.addRound);

// Item exchange — route requires POS access; approver PIN is enforced in the service
router.post("/:id/exchange", requirePermission("pos_access"), controller.exchangeItem);

module.exports = router;
