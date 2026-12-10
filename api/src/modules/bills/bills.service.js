const repo = require("./bills.repository");
const auditRepo = require("../audit/audit.repository");
const mpesaRepo = require("../mpesa/mpesa.repository");
const inventoryService = require("../inventory/services/inventory.sale.service");
const {
  AddRoundDTO,
  CreateBillDTO,
  UpdateBillStatusDTO,
  VoidBillDTO,
  ExchangeItemDTO,
} = require("./bills.dto");
const authService = require("../auth/auth.service");
const ownerMail = require("../../utils/ownerMail");
const collectionsService = require("../collections/collections.service");
const customerCredit = require("../customers/customers.credit.service");

// Lazy load broadcast to ensure socket server is initialized first
let broadcast;
function getBroadcast() {
  if (!broadcast) {
    broadcast = require("../../websocket/socket.server").broadcast;
  }
  return broadcast;
}

/* ---------- Bills ---------- */
exports.createBill = async (payload, context) => {
  const dto = CreateBillDTO(payload);

  // The bill belongs to the waiter holding the table; whoever enters it may
  // be someone else. Default: the person entering it.
  const ownerId = dto.owner_id || context.userId;
  if (ownerId !== context.userId) {
    const owner = await repo.findBillOwner(ownerId);
    if (!owner) throw new Error("BILL_OWNER_INVALID");
    // Owners are exempt from collection limits, so nobody else may put a
    // bill (and its debt) in an Owner's name. A transfer to an Owner still
    // works, because it needs that Owner's PIN or an Owner's approval.
    if (owner.role === "owner") throw new Error("BILL_OWNER_IS_OWNER");
  }

  // Enforce mode: nobody with a revoked credit limit takes on new debt.
  await collectionsService.assertCanServe([ownerId, context.userId]);

  // Customer profile: the one picked at the POS, else the one the typed name
  // (or an alias of it) belongs to. Its credit warnings were shown before the
  // bill was opened; they are recorded with the bill below.
  let credit = null;
  let lookedUp = false;
  try {
    const customerId = dto.customer_id || (await customerCredit.resolveName(dto.customer_name));
    if (customerId) credit = await customerCredit.getCredit(customerId);
    lookedUp = true;
  } catch (err) {
    // Never stop a sale over the credit check
    console.error("[BillsService] customer credit lookup failed:", err.message);
  }
  if (dto.customer_id && lookedUp && !credit) throw new Error("CUSTOMER_NOT_FOUND");

  const { data, error } = await repo.createBill({
    customer_name: dto.customer_name,
    status: "open",
    created_by: context.userId,
    owner_id: ownerId,
    ...(credit ? { customer_id: credit.customer.id } : dto.customer_id ? { customer_id: dto.customer_id } : {}),
  });

  if (error) throw new Error("FAILED_TO_CREATE_BILL");

  // Broadcast bill creation to all connected clients
  try {
    getBroadcast()("bill:created", {
      bill: data,
      createdBy: context.userId,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[BillsService] Failed to broadcast bill:created:",
      err.message,
    );
  }

  await auditRepo.log({
    entity: "bills",
    entity_id: data?.id,
    action: "BILL_CREATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: credit
      ? {
          customer_id: credit.customer.id,
          credit_band: credit.band,
          outstanding: credit.outstanding,
          // Opened despite these warnings
          credit_warnings: credit.warnings.map((w) => w.code),
        }
      : undefined,
  });

  return data;
};

exports.getBill = async (id) => {
  const { data, error } = await repo.findBillById(id);
  if (error || !data) throw new Error("BILL_NOT_FOUND");
  return data;
};

exports.listBills = async (filters) => {
  const { data, error, pagination } = await repo.listBills(filters);
  if (error) throw new Error("FAILED_TO_FETCH_BILLS");
  return { bills: data, pagination };
};

exports.updateStatus = async (id, payload, context) => {
  const dto = UpdateBillStatusDTO(payload);
  if (!dto.status) throw new Error("INVALID_BILL_STATUS");
  if (dto.status === "void") await assertVoidable(id);

  const { data, error } = await repo.updateBillStatus(
    id,
    dto.status,
    context.userId,
  );

  if (error || !data) throw new Error("FAILED_TO_UPDATE_BILL");

  await auditRepo.log({
    entity: "bills",
    entity_id: id,
    action: "BILL_STATUS_UPDATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: { status: dto.status },
  });

  return data;
};

/** Bills can be voided only in their first 24 hours (VOID_WINDOW_HOURS). */
async function assertVoidable(id) {
  const bill = await repo.getBillOwnership(id);
  if (!bill) throw new Error("BILL_NOT_FOUND");
  if (bill.void_expired) throw new Error("BILL_VOID_TOO_OLD");
}

exports.voidBill = async (id, context, reason) => {
  /**
   * Reverse inventory movements and journal entries posted at round submission,
   * then mark bill as void.
   */
  await assertVoidable(id);

  // Bank-verified M-Pesa money matched to this bill must be released back to
  // the notification (reverse allocation) first, or it would be stranded.
  if (await mpesaRepo.billHasActiveAllocations(id)) {
    throw new Error("BILL_HAS_MPESA_ALLOCATIONS");
  }

  const { error: reversalError } = await repo.reverseBillSale(id);
  if (reversalError) throw new Error("FAILED_TO_REVERSE_BILL_SALE");

  const { error } = await repo.updateBillStatus(id, "void", context.userId);

  if (error) throw new Error("FAILED_TO_VOID_BILL");

  // Broadcast bill void to all connected clients
  try {
    getBroadcast()("bill:voided", {
      billId: id,
      voidedBy: context.userId,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[BillsService] Failed to broadcast bill:voided:",
      err.message,
    );
  }

  await auditRepo.log({
    entity: "bills",
    entity_id: id,
    action: "BILL_VOIDED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    // Why (Open Bills page asks for it); optional for the sale screen's void.
    metadata: reason ? { reason: String(reason).trim().slice(0, 300) } : undefined,
  });

  return { id, status: "void" };
};

/* ---------- Item Exchange ---------- */

exports.exchangeItem = async (billId, payload, context) => {
  const dto = ExchangeItemDTO(payload);

  if (!dto.returned_item_id) throw new Error("RETURNED_ITEM_REQUIRED");
  if (!dto.returned_quantity || dto.returned_quantity < 1)
    throw new Error("INVALID_RETURNED_QUANTITY");
  if (!dto.replacement_product_id)
    throw new Error("REPLACEMENT_PRODUCT_REQUIRED");
  if (dto.replacement_quantity < 1)
    throw new Error("INVALID_REPLACEMENT_QUANTITY");
  if (dto.replacement_price < 0) throw new Error("INVALID_REPLACEMENT_PRICE");
  if (!dto.authorizer_pin) throw new Error("AUTHORIZER_PIN_REQUIRED");

  // 1. Verify PIN — check the authorizer's role has exchange_items permission
  const authorizer = await authService.verifyPinForAction(
    dto.authorizer_pin,
    "exchange_items",
  );

  // 2. Confirm bill is open
  const { data: bill, error: billError } = await repo.findBillById(billId);
  if (billError) {
    console.error("[exchangeItem] findBillById SQL error:", billError);
    throw new Error("BILL_NOT_FOUND");
  }
  if (!bill) throw new Error("BILL_NOT_FOUND");
  if (bill.status !== "open") throw new Error("BILL_NOT_OPEN");

  // 3. Validate returned item belongs to this bill and was created ≤ 6 hours ago
  const { data: roundItem, error: itemError } = await repo.findRoundItemById(
    dto.returned_item_id,
  );
  if (itemError || !roundItem) throw new Error("ROUND_ITEM_NOT_FOUND");
  if (roundItem.round.bill_id !== billId)
    throw new Error("ITEM_NOT_ON_THIS_BILL");
  if (roundItem.is_exchanged) throw new Error("ITEM_ALREADY_EXCHANGED");
  if (!roundItem.inventory_posted) throw new Error("ITEM_NOT_YET_POSTED");
  if (dto.returned_quantity > roundItem.quantity)
    throw new Error("INVALID_RETURNED_QUANTITY");

  const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000);
  const roundCreatedAt = new Date(roundItem.round.created_at);
  if (roundCreatedAt < sixHoursAgo) throw new Error("EXCHANGE_WINDOW_EXPIRED");

  // 4. Create an exchange round containing both the return line and the replacement line
  const roundNumber = await repo.getNextRoundNumber(billId);
  const { data: newRound, error: roundError } = await repo.createRound({
    bill_id: billId,
    round_number: roundNumber,
    created_by: context.userId,
    exchanged_by: authorizer.id,
  });
  if (roundError) throw new Error("FAILED_TO_CREATE_EXCHANGE_ROUND");

  // Return line: is_return = true, inventory_posted = true (post_round_sale skips it;
  //   inventory reversal handled separately by reverse_round_item below)
  // Replacement line: is_return = false, inventory_posted = false (post_round_sale will process it)
  const { error: insertError } = await repo.insertRoundItems([
    {
      round_id: newRound.id,
      product_id: roundItem.product_id,
      quantity: dto.returned_quantity,
      price: roundItem.price,
      is_return: true,
      inventory_posted: true,
    },
    {
      round_id: newRound.id,
      product_id: dto.replacement_product_id,
      quantity: dto.replacement_quantity,
      price: dto.replacement_price,
      is_return: false,
      inventory_posted: false,
    },
  ]);
  if (insertError) throw new Error("FAILED_TO_INSERT_EXCHANGE_ITEMS");

  // 5. Post inventory + revenue for replacement item only
  //    (post_round_sale skips items with inventory_posted = true, so return line is safe)
  const { error: saleError } = await repo.postRoundSale(newRound.id);
  if (saleError) throw new Error("FAILED_TO_POST_REPLACEMENT_SALE");

  // 6. Reverse inventory for original returned item
  const { error: reversalError } = await repo.reverseRoundItem(
    dto.returned_item_id,
    dto.returned_quantity,
  );
  console.log("ERROR", reversalError);
  if (reversalError) throw new Error("FAILED_TO_REVERSE_ITEM");

  // 7. Broadcast
  try {
    getBroadcast()("item:exchanged", {
      billId,
      returnedItemId: dto.returned_item_id,
      newRoundId: newRound.id,
      authorizedBy: authorizer.id,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[BillsService] Failed to broadcast item:exchanged:",
      err.message,
    );
  }

  await auditRepo.log({
    entity: "round_items",
    entity_id: dto.returned_item_id,
    action: "ITEM_EXCHANGED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: {
      bill_id: billId,
      returned_item_id: dto.returned_item_id,
      replacement_product_id: dto.replacement_product_id,
      replacement_price: dto.replacement_price,
      authorized_by: authorizer.id,
      authorized_by_name: authorizer.name,
    },
  });

  return { success: true, new_round_id: newRound.id };
};

/* ---------- Stats ---------- */
const getDateRange = (period) => {
  const now = new Date();
  let start;

  switch (period) {
    case "today":
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      break;
    case "week": {
      const day = now.getDay(); // 0=Sun
      start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - (day === 0 ? 6 : day - 1),
      );
      break;
    }
    case "month":
    default:
      start = new Date(now.getFullYear(), now.getMonth(), 1);
      break;
  }

  const end = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
  );
  return { startDate: start.toISOString(), endDate: end.toISOString() };
};

/* ======================================================
   OPEN BILLS FOR A DATE RANGE (POS "Open Bills" report)
   ====================================================== */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayEAT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const openBillDto = (b) => ({
  id: b.id,
  invoiceNumber: b.invoice_number,
  customerName: b.customer_name,
  status: b.status,
  createdAt: b.created_at,
  billDate: b.bill_date,
  servedBy: b.owner_name || b.created_by_name,
  ownerId: b.owner_id,
  ownerUser: b.owner_user,
  pendingTransfer: b.pending_transfer,
  transferCount: Number(b.transfer_count || 0),
  voidExpired: !!b.void_expired,
  enteredBy: b.created_by_name,
  total: r2(b.total),
  paid: r2(b.amount_paid),
  pending: r2(b.pending_amount),
  balance: r2(b.balance_due),
  payable: r2(b.payable_amount),
  lastPrompt: b.stk_status ? { status: b.stk_status, at: b.stk_at } : null,
});

const sumBills = (list) => ({
  count: list.length,
  total: r2(list.reduce((s, b) => s + b.total, 0)),
  paid: r2(list.reduce((s, b) => s + b.paid, 0)),
  pending: r2(list.reduce((s, b) => s + b.pending, 0)),
  balance: r2(list.reduce((s, b) => s + b.balance, 0)),
});

/**
 * Bills still open today, for the range from..to (EAT calendar days):
 *  - carriedForward: opened before `from` and still open
 *  - inRange: opened from `from` to `to` and still open
 *  - after `to` (when the range ends before today): totals only
 * Amounts are what each bill still owes now.
 */
exports.getOpenBillsSummary = async (query = {}) => {
  const to = query.to || todayEAT();
  const from = query.from || to;
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    const err = new Error("INVALID_DATE_RANGE");
    err.details = ["from and to must be dates (YYYY-MM-DD) with from on or before to"];
    throw err;
  }

  const bills = (await repo.listOpenBillsWithTotals()).map(openBillDto);
  const carriedForward = bills.filter((b) => b.billDate < from);
  const inRange = bills.filter((b) => b.billDate >= from && b.billDate <= to);
  const afterRange = bills.filter((b) => b.billDate > to);

  return {
    from,
    to,
    carriedForward: { ...sumBills(carriedForward), bills: carriedForward },
    inRange: { ...sumBills(inRange), bills: inRange },
    afterRange: sumBills(afterRange),
    totals: sumBills([...carriedForward, ...inRange]),
  };
};

exports.getMyStats = async (userId, period = "month") => {
  const { startDate, endDate } = getDateRange(period);

  const { data, error } = await repo.listBillsByUser(
    userId,
    startDate,
    endDate,
  );

  if (error) throw new Error("FAILED_TO_FETCH_STATS");

  const calcValue = (bill) =>
    (bill.rounds || [])
      .flatMap((r) => r.round_items || [])
      .reduce(
        (sum, item) => sum + parseFloat(item.price) * parseInt(item.quantity),
        0,
      );

  const hasItems = (bill) =>
    (bill.rounds || []).some((r) => (r.round_items || []).length > 0);

  const stats = {
    totalBills: data.length,
    openCount: 0,
    openValue: 0,
    closedCount: 0,
    closedValue: 0,
    voidedCount: 0,
    voidedValue: 0,
  };

  for (const bill of data) {
    const value = calcValue(bill);
    if (bill.status === "open") {
      stats.openCount++;
      stats.openValue += value;
    } else if (
      bill.status === "paid" ||
      bill.status === "completed" ||
      bill.status === "closed" ||
      bill.status === "awaiting_confirmation"
    ) {
      stats.closedCount++;
      stats.closedValue += value;
    } else if (bill.status === "void" && hasItems(bill)) {
      stats.voidedCount++;
      stats.voidedValue += value;
    }
  }

  stats.openValue = parseFloat(stats.openValue.toFixed(2));
  stats.closedValue = parseFloat(stats.closedValue.toFixed(2));
  stats.voidedValue = parseFloat(stats.voidedValue.toFixed(2));

  return stats;
};

/* ---------- Rounds ---------- */

exports.addRound = async (billId, payload, context) => {
  const dto = AddRoundDTO(payload);

  if (!dto.items.length) {
    throw new Error("INVALID_ROUND_DATA");
  }

  // Enforce mode: no new rounds on a revoked waiter's table, nor by them.
  const ownership = await repo.getBillOwnership(billId);
  await collectionsService.assertCanServe([ownership?.owner_id, context.userId]);

  /**
   * 1. Validate stock availability (Inventory module)
   *    - Check stock for new items
   *    - Also consider items already in the bill (prevent overselling across multiple rounds)
   */
  await inventoryService.assertStockAvailableForBill(billId, dto.items);

  /**
   * 2. Determine next round number
   */
  const roundNumber = await repo.getNextRoundNumber(billId);

  /**
   * 3. Create round
   */

  const { data: round, error: roundError } = await repo.createRound({
    bill_id: billId,
    round_number: roundNumber,
    created_by: context.userId,
  });

  if (roundError) {
    throw new Error("FAILED_TO_CREATE_ROUND");
  }

  /**
   * 4. Insert round items
   */
  const items = dto.items.map((item) => ({
    round_id: round.id,
    product_id: item.id,
    quantity: item.quantity,
    price: item.price,
  }));

  // A round that can't be saved whole, or whose sale can't be posted, is
  // removed again: otherwise the bill would show items that were never
  // charged or taken from stock, and a retry would add them twice.
  const discardRound = async (reason, err) => {
    console.error(`[BillsService] ${reason} for round ${round.id} on bill ${billId}:`, err?.message || err);
    const { error: delError } = await repo.deleteRound(round.id);
    if (delError) console.error(`[BillsService] could not remove round ${round.id}:`, delError.message);
  };

  const { error: itemsError } = await repo.insertRoundItems(items);

  if (itemsError) {
    await discardRound("round items not saved", itemsError);
    throw new Error("FAILED_TO_ADD_ROUND_ITEMS");
  }

  /**
   * 5. Post inventory deduction + revenue recognition at point of service
   *    (IFRS 15.31 — revenue when control transfers; IAS 2.34 — COGS matched)
   */
  const { error: saleError } = await repo.postRoundSale(round.id);
  if (saleError) {
    await discardRound("sale not posted", saleError);
    throw new Error("FAILED_TO_POST_ROUND_SALE");
  }

  // Broadcast round creation to all connected clients
  try {
    getBroadcast()("round:created", {
      billId,
      round,
      items,
      createdBy: context.userId,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      "[BillsService] Failed to broadcast round:created:",
      err.message,
    );
  }

  await auditRepo.log({
    entity: "rounds",
    entity_id: round.id,
    action: "ROUND_CREATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: {
      bill_id: billId,
      round_number: roundNumber,
      item_count: items.length,
    },
  });

  return { round, items };
};

/* ======================================================
   BILL OWNERSHIP
   A bill belongs to the waiter holding the table (owner_id), who carries
   its debt. Changing the owner is a request that becomes final when the new
   owner accepts with their PIN or an Owner (role) approves it in ERP,
   whichever comes first (decide_bill_owner_transfer).
   ====================================================== */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_STATUSES = ["open", "awaiting_confirmation"];
const isOwnerRole = (context) => context?.role === "owner";

/** Turn the SQL function's RAISE codes into mapped errors. */
const TRANSFER_SQL_ERRORS = new Set([
  "BILL_TRANSFER_NOT_FOUND",
  "BILL_TRANSFER_NOT_PENDING",
  "BILL_TRANSFER_BILL_CLOSED",
  "BILL_TRANSFER_OWNER_CHANGED",
  "BILL_TRANSFER_INVALID_DECISION",
]);
const mapTransferError = (err) => {
  if (TRANSFER_SQL_ERRORS.has(err.message)) {
    const e = new Error(err.message);
    if (err.detail) e.details = [err.detail];
    return e;
  }
  return err;
};

const logTransfer = (action, transfer, context, extra = {}) =>
  auditRepo
    .log({
      entity: "bills",
      entity_id: transfer.bill_id,
      action,
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: {
        transfer_id: transfer.id,
        from_owner: transfer.from_owner,
        to_owner: transfer.to_owner,
        ...extra,
      },
    })
    .catch((err) => console.error("[BillsService] Audit log failed:", err.message));

/** Staff a bill can be opened for or transferred to. */
exports.listBillOwners = () => repo.listBillOwners();

/** A bill changes owner at most MAX_BILL_TRANSFERS times. */
async function assertTransfersLeft(billOrId) {
  const bill = typeof billOrId === "string" ? await repo.getBillOwnership(billOrId) : billOrId;
  if (bill && bill.transfer_count >= repo.MAX_BILL_TRANSFERS) throw new Error("BILL_TRANSFER_LIMIT");
}

async function decide(transferId, decision, context, note, billId) {
  if (billId && (decision === "accepted" || decision === "approved")) await assertTransfersLeft(billId);
  try {
    return await repo.decideOwnerTransfer({ transferId, decision, decidedBy: context.userId, note });
  } catch (err) {
    throw mapTransferError(err);
  }
}

/** Ask for a bill to move to another waiter. With the new owner's PIN it happens at once. */
exports.requestOwnerTransfer = async (billId, payload = {}, context) => {
  if (!UUID_RE.test(billId || "")) throw new Error("BILL_NOT_FOUND");
  const bill = await repo.getBillOwnership(billId);
  if (!bill) throw new Error("BILL_NOT_FOUND");
  if (!OPEN_STATUSES.includes(bill.status)) throw new Error("BILL_TRANSFER_BILL_CLOSED");

  const toOwner = payload.toUserId;
  if (!UUID_RE.test(toOwner || "")) throw new Error("BILL_OWNER_INVALID");
  if (toOwner === bill.owner_id) throw new Error("BILL_TRANSFER_SAME_OWNER");
  await assertTransfersLeft(bill);
  if (!(await repo.findBillOwner(toOwner))) throw new Error("BILL_OWNER_INVALID");

  // Check the PIN before creating anything, so a wrong PIN leaves no request behind.
  let acceptedBy = null;
  if (payload.pin) acceptedBy = await verifyNewOwnerPin(payload.pin, toOwner);

  const note = typeof payload.note === "string" ? payload.note.trim().slice(0, 300) || null : null;
  const transfer = await repo.createOwnerTransfer({
    billId,
    fromOwner: bill.owner_id,
    toOwner,
    requestedBy: context.userId,
    note,
  });
  logTransfer("BILL_OWNER_TRANSFER_REQUESTED", transfer, context, { note });

  if (!acceptedBy) {
    await repo.touchBill(billId).catch(() => {});
    notifyOwnersOfTransfer(bill, transfer, note).catch(() => {});
    return { transfer: { ...transfer }, status: "pending" };
  }

  const result = await decide(transfer.id, "accepted", { ...context, userId: acceptedBy }, "accepted with PIN at request", billId);
  logTransfer("BILL_OWNER_TRANSFER_ACCEPTED", transfer, { ...context, userId: acceptedBy });
  return { transfer: { ...transfer, status: "accepted" }, status: "accepted", result };
};

/** The new owner accepts a pending transfer with their PIN. */
exports.acceptOwnerTransfer = async (transferId, payload = {}, context) => {
  if (!UUID_RE.test(transferId || "")) throw new Error("BILL_TRANSFER_NOT_FOUND");
  const transfer = await repo.getOwnerTransfer(transferId);
  if (!transfer) throw new Error("BILL_TRANSFER_NOT_FOUND");
  if (transfer.status !== "pending") throw new Error("BILL_TRANSFER_NOT_PENDING");

  const acceptedBy = await verifyNewOwnerPin(payload.pin, transfer.to_owner);
  const result = await decide(transferId, "accepted", { ...context, userId: acceptedBy }, "accepted with PIN", transfer.bill_id);
  logTransfer("BILL_OWNER_TRANSFER_ACCEPTED", transfer, { ...context, userId: acceptedBy });
  return result;
};

/** An Owner approves or rejects a pending transfer (ERP). */
exports.decideOwnerTransferAsOwner = async (transferId, approve, payload = {}, context) => {
  if (!isOwnerRole(context)) throw new Error("FORBIDDEN");
  if (!UUID_RE.test(transferId || "")) throw new Error("BILL_TRANSFER_NOT_FOUND");
  const transfer = await repo.getOwnerTransfer(transferId);
  if (!transfer) throw new Error("BILL_TRANSFER_NOT_FOUND");

  const note = typeof payload.note === "string" ? payload.note.trim().slice(0, 300) || null : null;
  if (!approve && !note) throw new Error("BILL_TRANSFER_REASON_REQUIRED");

  const result = await decide(transferId, approve ? "approved" : "rejected", context, note, transfer.bill_id);
  if (!approve) await repo.touchBill(transfer.bill_id).catch(() => {});
  logTransfer(approve ? "BILL_OWNER_TRANSFER_APPROVED" : "BILL_OWNER_TRANSFER_REJECTED", transfer, context, { note });
  return result;
};

/** Withdraw a pending request: whoever asked, either waiter involved, or an Owner. */
exports.cancelOwnerTransfer = async (transferId, context) => {
  if (!UUID_RE.test(transferId || "")) throw new Error("BILL_TRANSFER_NOT_FOUND");
  const transfer = await repo.getOwnerTransfer(transferId);
  if (!transfer) throw new Error("BILL_TRANSFER_NOT_FOUND");
  const involved = [transfer.requested_by, transfer.from_owner, transfer.to_owner].includes(context.userId);
  if (!involved && !isOwnerRole(context)) throw new Error("FORBIDDEN");

  const result = await decide(transferId, "cancelled", context, "withdrawn");
  await repo.touchBill(transfer.bill_id).catch(() => {});
  logTransfer("BILL_OWNER_TRANSFER_CANCELLED", transfer, context);
  return result;
};

exports.listOwnerTransfers = async (query = {}, context) => {
  if (!isOwnerRole(context)) throw new Error("FORBIDDEN");
  const status = query.status || "pending";
  if (!["pending", "accepted", "approved", "rejected", "cancelled"].includes(status)) {
    throw new Error("BILL_TRANSFER_INVALID_FILTER");
  }
  const limit = Math.min(500, Math.max(1, parseInt(query.limit, 10) || 200));
  const rows = await repo.listOwnerTransfers({ status, limit });
  return rows.map((r) => ({
    id: r.id,
    billId: r.bill_id,
    status: r.status,
    note: r.note,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    invoiceNumber: r.invoice_number,
    customerName: r.customer_name,
    billStatus: r.bill_status,
    total: r2(r.total),
    balance: r2(r.balance_due),
    fromUser: r.from_user,
    toUser: r.to_user,
    requestedBy: r.requested_by,
    decidedBy: r.decided_by,
  }));
};

/** Email the Owners that a transfer waits for approval (or the new owner's PIN). */
async function notifyOwnersOfTransfer(bill, transfer, note) {
  const names = await repo.getProfileNames([transfer.from_owner, transfer.to_owner, transfer.requested_by]);
  const from = names[transfer.from_owner] || "a waiter";
  const to = names[transfer.to_owner] || "another waiter";
  await ownerMail.sendToOwners({
    subject: `Bill transfer waiting: ${bill.invoice_number} from ${from} to ${to}`,
    heading: "A bill transfer is waiting",
    lines: [
      `${names[transfer.requested_by] || "Someone"} asked to move bill ${bill.invoice_number}` +
        `${bill.customer_name ? ` (${bill.customer_name})` : ""} from ${from} to ${to}.`,
      note ? `Note: "${note}"` : "",
      `It becomes final when ${to} accepts it with their PIN on the POS or an Owner approves it.`,
    ].filter(Boolean),
    actionUrl: ownerMail.erpUrl("/approvals?tab=transfers"),
    actionLabel: "Review in ERP",
  });
}

/** The PIN must be the new owner's own. Returns their user id. */
async function verifyNewOwnerPin(pin, toOwner) {
  if (!pin) throw new Error("INVALID_CREDENTIALS");
  const who = await authService.verifyPinForAction(String(pin), "pos_access");
  if (who.id !== toOwner) throw new Error("BILL_TRANSFER_WRONG_PIN");
  return who.id;
}
