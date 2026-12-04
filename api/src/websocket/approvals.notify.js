/**
 * Tells the approvers (Owners and Directors, the roles the approve routes
 * allow) that an item joined or left the ERP Approvals page, so its sidebar
 * badge and lists refresh at once.
 *
 *   approval:pending  → { kind, id, label, timestamp }
 *   approval:decided  → { kind, id, decision, timestamp }
 *
 * kind: "stock-take" | "receipt" | "exchange"
 *
 * Never throws: a failed broadcast must not fail the request.
 */

const APPROVER_ROOMS = ["role:owner", "role:director"];

const send = (event, payload) => {
  try {
    // Lazy: the socket server is set up after the modules load
    const { getIO } = require("./socket.server");
    const io = getIO?.();
    if (!io) return;
    io.to(APPROVER_ROOMS).emit(event, { ...payload, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error(`[Approvals] Failed to broadcast ${event}:`, err.message);
  }
};

exports.approvalPending = (kind, id, label) => send("approval:pending", { kind, id, label });

exports.approvalDecided = (kind, id, decision) => send("approval:decided", { kind, id, decision });
