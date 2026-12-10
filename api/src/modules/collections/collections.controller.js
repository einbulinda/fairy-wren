const service = require("./collections.service");
const debts = require("./collections.debts.service");
const management = require("./collections.management.service");
const { buildContext, respond } = require("../../utils/common");

exports.getStatus = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await service.getStatus(buildContext(req)));
  } catch (err) {
    next(err);
  }
};

/* ── Management checkpoint (ERP → Collections) ── */

exports.listManagement = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await management.list(buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.suggestContact = async (req, res, next) => {
  try {
    respond(res, 200, await management.suggestContact(req.params.id, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.assignCollection = async (req, res, next) => {
  try {
    respond(res, 200, await management.assign(req.params.id, req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.assignCollections = async (req, res, next) => {
  try {
    respond(res, 200, await management.assignMany(req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.releaseCollection = async (req, res, next) => {
  try {
    respond(res, 200, await management.release(req.params.id, req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.listApprovals = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await service.listApprovals(req.query, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.decide = async (req, res, next) => {
  try {
    respond(res, 200, await service.decide(req.params.id, req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.countPending = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await service.countPending(buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.submit = async (req, res, next) => {
  try {
    respond(res, 201, await service.submit(req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

const run = (fn, status = 200) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, status, await fn(req));
  } catch (err) {
    next(err);
  }
};

exports.restoreLimit = run((req) => service.restoreLimit(req.params.id, req.body, buildContext(req)));
exports.listRecoveries = run((req) => service.listRecoveries(req.query, buildContext(req)));
exports.countRecoveries = run((req) => service.countRecoveriesToConfirm(buildContext(req)));
exports.decideRecovery = run((req) =>
  service.decideRecovery(req.params.id, req.params.action, req.body, buildContext(req)),
);

/* ── Stage 6: debts, bad debts, reports ── */
const fresh = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await fn(req, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getDebts = fresh((req, ctx) => debts.getDebts(ctx));
exports.getDepartedSummary = fresh((req, ctx) => debts.getDepartedSummary(ctx));
exports.listWriteOffs = fresh((req, ctx) => debts.listWriteOffs(req.query, ctx));
exports.getPromiseReport = fresh((req, ctx) => debts.getPromiseReport(req.query, ctx));
exports.getCheckpointLog = fresh((req, ctx) => debts.getCheckpointLog(req.query, ctx));
exports.writeOff = fresh((req, ctx) => debts.writeOff(req.params.id, req.body, ctx));
