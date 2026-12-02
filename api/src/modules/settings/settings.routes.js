const express = require("express");
const controller = require("./settings.controller");
const { requireRole } = require("../../middleware/rbac.middleware");

const router = express.Router();

router.get("/", controller.getSettings);
router.put("/", requireRole("owner"), controller.updateSettings);

// Collection notifications go to the Owners' email addresses (ERP → Users)
router.get("/owner-recipients", requireRole("owner"), controller.getOwnerRecipients);
router.post("/test-owner-email", requireRole("owner"), controller.sendOwnerTestEmail);

module.exports = router;
