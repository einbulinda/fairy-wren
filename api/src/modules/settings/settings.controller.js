const service = require("./settings.service");
const { respond } = require("../../utils/common");

exports.getSettings = async (req, res, next) => {
  try {
    const data = await service.getSettings();
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.updateSettings = async (req, res, next) => {
  try {
    const data = await service.updateSettings(req.body);
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

const ownerMail = require("../../utils/ownerMail");

/** GET /settings/owner-recipients → which Owners will receive collection emails. */
exports.getOwnerRecipients = async (req, res, next) => {
  try {
    const { withEmail, withoutEmail } = await ownerMail.ownerRecipients();
    respond(res, 200, {
      withEmail: withEmail.map(({ id, name, email }) => ({ id, name, email })),
      withoutEmail,
    });
  } catch (err) {
    next(err);
  }
};

/** POST /settings/test-owner-email → send a test message to every Owner with an address. */
exports.sendOwnerTestEmail = async (req, res, next) => {
  try {
    const result = await ownerMail.sendToOwners({
      subject: "Fairy Wren: test notification",
      heading: "Collection notifications are working",
      lines: [
        `${req.user?.name || "An Owner"} sent this test from ERP Settings.`,
        "Approvals for collection plans, extensions and bill transfers will be emailed to this address.",
      ],
      actionUrl: ownerMail.erpUrl("/approvals"),
      actionLabel: "Open Approvals",
    });
    respond(res, 200, result);
  } catch (err) {
    next(err);
  }
};
