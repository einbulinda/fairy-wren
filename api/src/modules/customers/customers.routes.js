const express = require("express");
const controller = require("./customers.controller");

const router = express.Router();

// POS: name suggestions and credit check — must come before /:id routes
router.get("/lookup", controller.lookup);
router.get("/credit-check", controller.creditCheck);

// Discovery — must come before /:id routes
router.get("/unlinked/names", controller.listUnlinkedNames);
router.get("/unlinked/bills", controller.listUnlinkedBillsForName);

// Accounts
router.get("/", controller.listAccounts);
router.post("/", controller.createAccount);
router.get("/:id/bills", controller.getAccountBills);
router.post("/:id/link", controller.linkName);
router.post("/:id/link-bills", controller.linkBills);
router.delete("/:id/bills/:billId", controller.unlinkBill);
router.patch("/:id", controller.updateAccount);

// Credit profile: score, limit, director link, aliases
router.get("/:id/credit", controller.getCredit);
router.patch("/:id/credit", controller.updateCredit);
router.post("/:id/aliases", controller.addAlias);
router.delete("/:id/aliases/:aliasId", controller.removeAlias);
router.delete("/:id", controller.deleteAccount);

module.exports = router;
