const service = require("./collections.service");
const { buildContext, respond } = require("../../utils/common");

exports.getStatus = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    respond(res, 200, await service.getStatus(buildContext(req)));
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
