const service = require("./mpesa.service");
const stkService = require("./stk.service");
const { buildContext, respond } = require("../../utils/common");

exports.listTransactions = async (req, res, next) => {
  try {
    respond(res, 200, await service.listTransactions(req.query, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getTransaction = async (req, res, next) => {
  try {
    respond(res, 200, await service.getTransaction(req.params.id, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getSuggestions = async (req, res, next) => {
  try {
    respond(res, 200, await service.getSuggestions(req.params.id, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.listStaff = async (req, res, next) => {
  try {
    respond(res, 200, await service.listStaff());
  } catch (err) {
    next(err);
  }
};

exports.allocate = async (req, res, next) => {
  try {
    respond(res, 201, await service.allocate(req.params.id, req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getRecent = async (req, res, next) => {
  try {
    respond(res, 200, await service.getRecent());
  } catch (err) {
    next(err);
  }
};

exports.getRegister = async (req, res, next) => {
  try {
    respond(res, 200, await service.getRegister(req.query, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getSummary = async (req, res, next) => {
  try {
    respond(res, 200, await service.getSummary());
  } catch (err) {
    next(err);
  }
};

exports.listPayouts = async (req, res, next) => {
  try {
    respond(res, 200, await service.listPayouts(req.query));
  } catch (err) {
    next(err);
  }
};

exports.payTips = async (req, res, next) => {
  try {
    respond(res, 201, await service.payTips(req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.reverseAllocation = async (req, res, next) => {
  try {
    respond(res, 200, await service.reverseAllocation(req.params.id, req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

/* ── M-Pesa Express (STK Push) ── */

exports.getStkConfig = async (req, res, next) => {
  try {
    respond(res, 200, await stkService.getConfig());
  } catch (err) {
    next(err);
  }
};

exports.initiateStk = async (req, res, next) => {
  try {
    respond(res, 201, await stkService.initiate(req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getStkSavedPhone = async (req, res, next) => {
  try {
    const { billId, batchId } = req.query;
    respond(res, 200, await stkService.getSavedPhone({ billId, batchId }, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getStkRequest = async (req, res, next) => {
  try {
    respond(res, 200, await stkService.getRequest(req.params.id, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.listStkRequests = async (req, res, next) => {
  try {
    respond(res, 200, await stkService.listForBill(req.query.billId, buildContext(req), req.query.batchId));
  } catch (err) {
    next(err);
  }
};

exports.createStkBatch = async (req, res, next) => {
  try {
    respond(res, 200, await stkService.createBatch(req.body, buildContext(req)));
  } catch (err) {
    next(err);
  }
};

exports.getStkBatch = async (req, res, next) => {
  try {
    respond(res, 200, await stkService.getBatch(req.params.id, buildContext(req)));
  } catch (err) {
    next(err);
  }
};
