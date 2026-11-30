const service = require("./products.service");
const { respond, buildContext } = require("../../utils/common");


exports.listProducts = async (req, res, next) => {
  try {
    const data = await service.list(req.query);
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.getProduct = async (req, res, next) => {
  try {
    const data = await service.getById(req.params.productId);
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.createProduct = async (req, res, next) => {
  try {
    const data = await service.create(req.body, buildContext(req));
    respond(res, 201, data);
  } catch (err) {
    next(err);
  }
};

exports.updateProduct = async (req, res, next) => {
  try {
    const data = await service.update(
      req.params.productId,
      req.body,
      buildContext(req),
    );
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.updateProductStatus = async (req, res, next) => {
  try {
    const data = await service.updateStatus(
      req.params.productId,
      req.body.status,
      buildContext(req),
    );
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.archiveProduct = async (req, res, next) => {
  try {
    await service.archive(req.params.productId, buildContext(req));
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

exports.getProductPurchaseHistory = async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const data = await service.getPurchaseHistory(req.params.productId, {
      from,
      to,
    });
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.getProductSalesHistory = async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const data = await service.getSalesHistory(req.params.productId, {
      from,
      to,
    });
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.getProductStatement = async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const data = await service.getProductStatement(req.params.productId, { from, to });
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.uploadProductImage = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: "No image provided" });
    const data = await service.uploadImage(req.params.productId, req.file);
    respond(res, 200, data);
  } catch (err) { next(err); }
};

exports.removeProductImage = async (req, res, next) => {
  try {
    const data = await service.removeImage(req.params.productId);
    respond(res, 200, data);
  } catch (err) { next(err); }
};

exports.getProductInsights = async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const data = await service.getProductInsights(req.params.productId, {
      from,
      to,
    });
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.getTopSellers = async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, max-age=300");
    respond(res, 200, await service.getTopSellers());
  } catch (err) {
    next(err);
  }
};
