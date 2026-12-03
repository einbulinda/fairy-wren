const express = require("express");
const controller = require("./collections.controller");

/**
 * Daily collection checkpoint (POS). Any signed-in user; the service decides
 * whether it applies (Owners are exempt).
 */
const router = express.Router();

router.get("/checkpoint", controller.getStatus);
router.post("/checkpoint", controller.submit);

module.exports = router;
