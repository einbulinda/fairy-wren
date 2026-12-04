const stockTakeRepo = require("../repos/inventory.stocktake.repository");
const readRepo = require("../repos/inventory.read.repository");
const stockTakeReadRepo = require("../repos/inventory.stocktake.read.repository");
const adjustmentsRepo = require("../repos/inventory.adjustments.repository");
const auditRepo = require("../../audit/audit.repository");
const approvals = require("../../../websocket/approvals.notify");

// Lazy load broadcast to ensure socket server is initialized first
let broadcast;
function getBroadcast() {
  if (!broadcast) {
    broadcast = require("../../../websocket/socket.server").broadcast;
  }
  return broadcast;
}

exports.createSession = async (payload, context) => {
  const { stockTakeName, stockTakeType = "full", location } = payload;

  if (!stockTakeName) {
    throw new Error("STOCK_TAKE_NAME_REQUIRED");
  }

  const { data, error } = await stockTakeRepo.createSession({
    userId: context.userId,
    stockTakeName,
    stockTakeType,
    location,
  });

  if (error) {
    throw new Error("FAILED_TO_CREATE_STOCK_TAKE");
  }

  // 🔍 AUDIT: orchestration event
  await auditRepo.log({
    entity: "stock_takes",
    entity_id: data,
    action: "STOCK_TAKE_SESSION_CREATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: {
      stockTakeName,
      stockTakeType,
      location,
    },
  });

  return { stockTakeId: data };
};

exports.recordItem = async (payload) => {
  const { stockTakeId, productId, physicalQty, reason, notes } = payload;

  if (!stockTakeId || !productId) {
    throw new Error("INVALID_STOCK_TAKE_ITEM");
  }

  const { data, error } = await stockTakeRepo.recordItem({
    stockTakeId,
    productId,
    physicalQty,
    reason,
    notes,
  });

  if (error) {
    throw new Error("FAILED_TO_RECORD_STOCK_TAKE_ITEM");
  }
  // No audit here (high-frequency operation)
  return data;
};

exports.completeSession = async (stockTakeId, context) => {
  if (!stockTakeId) {
    throw new Error("STOCK_TAKE_ID_REQUIRED");
  }

  const { data, error } = await stockTakeRepo.completeSession(
    stockTakeId,
    context.userId,
  );

  if (error) {
    throw new Error("FAILED_TO_COMPLETE_STOCK_TAKE");
  }

  // 🔍 AUDIT: submission event
  await auditRepo.log({
    entity: "stock_takes",
    entity_id: stockTakeId,
    action: "STOCK_TAKE_SUBMITTED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
  });

  approvals.approvalPending("stock-take", stockTakeId, data?.stock_take_name || "Stock Take");

  // Broadcast stock take submission for manager notification
  try {
    getBroadcast()(
      "stocktake:awaiting_approval",
      {
        stockTakeId,
        stockTakeName: data?.stock_take_name || "Stock Take",
        submittedBy: context.userId,
        timestamp: new Date().toISOString(),
      },
      { permissions: ["approve_stock_take"] },
    );
  } catch (err) {
    console.error(
      "[StockTakeService] Failed to broadcast stocktake:awaiting_approval:",
      err.message,
    );
  }

  return data;
};

exports.approve = async (stockTakeId, { notes } = {}, context) => {
  if (!stockTakeId) {
    throw new Error("STOCK_TAKE_ID_REQUIRED");
  }

  const { data, error } = await stockTakeRepo.approve(
    stockTakeId,
    context.userId,
    notes,
  );

  if (error) {
    throw new Error("FAILED_TO_APPROVE_STOCK_TAKE");
  }

  // 🔍 AUDIT: approval = inventory mutation
  await auditRepo.log({
    entity: "stock_takes",
    entity_id: stockTakeId,
    action: "STOCK_TAKE_APPROVED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: { notes },
  });

  approvals.approvalDecided("stock-take", stockTakeId, "approved");

  // Broadcast stock take approval
  try {
    getBroadcast()("stocktake:approved", {
      stockTakeId,
      stockTakeName: data?.stock_take_name || "Stock Take",
      approvedBy: context.userId,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[StockTakeService] Failed to broadcast stocktake:approved:",
      err.message,
    );
  }

  return data;
};

exports.reject = async (stockTakeId, { reason } = {}, context) => {
  if (!stockTakeId) {
    throw new Error("STOCK_TAKE_ID_REQUIRED");
  }

  const { data, error } = await stockTakeRepo.reject(
    stockTakeId,
    context.userId,
    reason || "",
  );

  if (error) {
    throw new Error("FAILED_TO_REJECT_STOCK_TAKE");
  }

  await auditRepo.log({
    entity: "stock_takes",
    entity_id: stockTakeId,
    action: "STOCK_TAKE_REJECTED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: { reason },
  });

  approvals.approvalDecided("stock-take", stockTakeId, "rejected");

  // Broadcast stock take rejection
  try {
    getBroadcast()("stocktake:rejected", {
      stockTakeId,
      stockTakeName: data?.stock_take_name || "Stock Take",
      rejectedBy: context.userId,
      reason: reason || "",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[StockTakeService] Failed to broadcast stocktake:rejected:",
      err.message,
    );
  }

  return data;
};

exports.getIncompleteSessions = async (userId) => {
  const { data, error } = await readRepo.getIncompleteStockTakes(userId);

  if (error) {
    throw new Error("FAILED_TO_FETCH_STOCK_TAKES");
  }

  return (data || []).map(({ stock_take_items, profiles, ...session }) => ({
    ...session,
    item_count: stock_take_items?.[0]?.count ?? 0,
    performed_by: profiles?.name ?? null,
  }));
};

exports.getSessionItems = async (sessionId) => {
  const { data, error } = await readRepo.getStockTakeItems(sessionId);

  if (error) {
    throw new Error("FAILED_TO_FETCH_STOCK_TAKE_ITEMS");
  }

  // Preserve v1 mapping
  return (data || []).map(({ products, ...item }) => ({
    ...item,
    product_name: products?.name ?? null,
  }));
};

exports.getStockTakeDetail = async (id) => {
  const { data, error } = await stockTakeReadRepo.getStockTakeById(id);

  if (error) {
    throw new Error("FAILED_TO_FETCH_STOCK_TAKE_DETAIL");
  }

  return data;
};

exports.getAdjustmentInsights = async (filters) => {
  const { data, error } =
    await stockTakeReadRepo.getAdjustmentInsights(filters);
  if (error) throw new Error("FAILED_TO_FETCH_ADJUSTMENT_INSIGHTS");
  return data || [];
};

exports.getAdjustmentsReport = async (filters) => {
  const { data, error } =
    await stockTakeReadRepo.getStockTakeAdjustments(filters);

  if (error) {
    throw new Error("FAILED_TO_FETCH_STOCK_TAKE_ADJUSTMENTS");
  }

  return data || [];
};
