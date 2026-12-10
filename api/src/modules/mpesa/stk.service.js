/**
 * M-Pesa Express (STK Push): the cashier sends a PIN prompt for a bill; KCB's
 * callback (or the till IPN) applies the payment. See
 * plans/KCB_STK_PUSH_IMPLEMENTATION_PLAN.md and migration 20261126_002.
 *
 * Batches (migration 20261205_001): one prompt for several open bills of a
 * customer. The batch has a temporary reference (FB…, the prompt's account
 * reference); the money is split over its bills, oldest first.
 *
 * Configuration (api/.env):
 *   KCB_STK_ENABLED=true          shows the POS button and allows prompts
 *   KCB_STK_TILL_NUMBER           our KCB till (invoiceNumber prefix)
 *   KCB_STK_CALLBACK_BASE         callback address up to the token, e.g.
 *                                 https://api.fairywren.co.ke/kcb/stk/ (production, served by this API)
 *                                 https://api.fairywren.co.ke/kcb/qa/  (QA, nginx → QA API /kcb/stk/)
 *                                 The token is appended; the whole URL must be ≤ 50 chars.
 *   KCB_STK_INVOICE_SEPARATOR     "-" (PDF) or "#" (Postman); default "-"
 *   KCB_STK_DESCRIPTION           shown on the prompt; default "Fairy Wren"
 *   + Buni credentials, see integrations/buni.client.js
 */
const crypto = require("crypto");
const repo = require("./stk.repository");
const mpesaRepo = require("./mpesa.repository");
const buni = require("../integrations/buni.client");
const auditRepo = require("../audit/audit.repository");
const logger = require("../../utils/logger");
const creditRepo = require("../customers/customers.credit.repository");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9]{10,12}$/;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Prompt lifetime before it is marked "no response" (plan §2). */
const PROMPT_TIMEOUT_SECONDS = 180;
/** Minimum gap between prompts for the same bill (plan §4.3). */
const RESEND_COOLDOWN_SECONDS = 20;
/** M-Pesa's per-transaction maximum. */
const MAX_AMOUNT = 250000;
/** Bills in one batch prompt. */
const MAX_BATCH_BILLS = 30;
/** Opening the same bills again within this time keeps the batch's reference. */
const BATCH_REUSE_HOURS = 12;
const CALLBACK_MAX_LENGTH = 50;
/** Callback token length: 12 when the URL allows, never below 10 (~59 bits). */
const TOKEN_MAX_LENGTH = 12;
const TOKEN_MIN_LENGTH = 10;

/** Longest token that keeps base + /kcb/stk/ + token within KCB's 50 characters. */
const tokenLength = (callbackBase) =>
  Math.min(TOKEN_MAX_LENGTH, CALLBACK_MAX_LENGTH - callbackBase.length - 1); // 1 = "/"

const fail = (code, detail) => {
  const err = new Error(code);
  if (detail) err.details = [detail];
  return err;
};

/* ======================================================
   CONFIGURATION
   ====================================================== */

function config() {
  return {
    enabled: process.env.KCB_STK_ENABLED === "true",
    mock: buni.isMock(),
    till: (process.env.KCB_STK_TILL_NUMBER || "").trim(),
    callbackBase: (process.env.KCB_STK_CALLBACK_BASE || "").trim().replace(/\/+$/, ""),
    separator: process.env.KCB_STK_INVOICE_SEPARATOR || "-",
    description: (process.env.KCB_STK_DESCRIPTION || "Fairy Wren").slice(0, 30),
  };
}

/** What is missing or wrong in the configuration (empty when ready). */
function configProblems(cfg = config()) {
  const problems = [];
  if (!cfg.till) problems.push("KCB_STK_TILL_NUMBER is not set");
  if (!cfg.callbackBase) problems.push("KCB_STK_CALLBACK_BASE is not set");
  else {
    if (!cfg.mock && !cfg.callbackBase.startsWith("https://")) {
      problems.push("KCB_STK_CALLBACK_BASE must be https");
    }
    if (tokenLength(cfg.callbackBase) < TOKEN_MIN_LENGTH) {
      const length = cfg.callbackBase.length + 1 + TOKEN_MIN_LENGTH;
      problems.push(`callback URL would be ${length} characters; KCB allows ${CALLBACK_MAX_LENGTH}`);
    }
  }
  if (!cfg.mock && !(process.env.KCB_BUNI_BASE_URL || "").trim()) {
    problems.push("KCB_BUNI_BASE_URL is not set");
  }
  if (!cfg.mock && (!process.env.KCB_CONSUMER_KEY || !process.env.KCB_CONSUMER_SECRET)) {
    problems.push("KCB_CONSUMER_KEY / KCB_CONSUMER_SECRET are not set");
  }
  if (`${cfg.till}${cfg.separator}FW0000`.length > 30) {
    problems.push("invoiceNumber would exceed 30 characters");
  }
  return problems;
}

/* ======================================================
   HELPERS
   ====================================================== */

/** "0712 345 678" / "712345678" / "+254712345678" / "0112…" → "2547…"/"2541…", else null. */
function normalizeStkPhone(input) {
  const digits = String(input ?? "").replace(/[\s-]/g, "").replace(/^\+/, "");
  if (!/^\d+$/.test(digits)) return null;
  let n = digits;
  if (/^0[17]\d{8}$/.test(n)) n = `254${n.slice(1)}`;
  else if (/^[17]\d{8}$/.test(n)) n = `254${n}`;
  return /^254[17]\d{8}$/.test(n) ? n : null;
}

/** `length` random base62 characters (12 ≈ 71 bits) for the callback URL. */
function newCallbackToken(length = TOKEN_MAX_LENGTH) {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (const b of bytes) out += BASE62[b % 62];
  return out;
}

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

/** KCB "yyyyMMddHHmmss" (EAT) → Date, or null. */
function parseKcbTimestamp(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(v ?? "").trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}+03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

const maskMsisdn = (s) => (s ? `${s.slice(0, 4)}****${s.slice(-3)}` : null);

const canSeePhone = (context) =>
  ["owner", "admin"].includes(context?.role) ||
  (context?.permissions ?? []).includes("manage_mpesa") ||
  false;

function statusText(row) {
  switch (row.status) {
    case "pending":
    case "waiting":
      return "Waiting for the customer to enter their M-Pesa PIN";
    case "paid":
      return row.problem ? `Paid — ${row.problem}` : "Paid";
    case "cancelled":
      return "Cancelled by the customer";
    case "failed":
      return row.result_code === 2001 ? "Wrong M-Pesa PIN" : row.result_desc || "Payment failed";
    case "no_response":
      return row.result_code === 1037 ? "Customer's phone could not be reached" : "No response from the customer";
    case "request_failed":
      return `Prompt could not be sent${row.result_desc ? `: ${row.result_desc}` : ""}`;
    default:
      return row.status;
  }
}

function toDto(row, context) {
  const own = context?.userId && row.requested_by === context.userId;
  const created = new Date(row.created_at);
  return {
    id: row.id,
    billId: row.bill_id,
    batchId: row.batch_id ?? null,
    batchReference: row.batch_reference ?? null,
    billName: row.bill_name,
    amount: Number(row.amount),
    accountRef: row.account_ref,
    phone: own || canSeePhone(context) ? row.phone : maskMsisdn(row.phone),
    status: row.status,
    active: ["pending", "waiting"].includes(row.status),
    statusText: statusText(row),
    resultCode: row.result_code,
    resultDesc: row.result_desc,
    receipt: row.mpesa_receipt,
    paidAmount: row.paid_amount == null ? null : Number(row.paid_amount),
    paidAt: row.paid_at,
    paidVia: row.paid_via,
    transactionId: row.mpesa_transaction_id,
    problem: row.problem,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: new Date(created.getTime() + PROMPT_TIMEOUT_SECONDS * 1000).toISOString(),
  };
}

/* ======================================================
   POS
   ====================================================== */

exports.getConfig = async () => {
  const cfg = config();
  return {
    enabled: cfg.enabled && configProblems(cfg).length === 0,
    mock: cfg.mock,
    timeoutSeconds: PROMPT_TIMEOUT_SECONDS,
    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    maxAmount: MAX_AMOUNT,
  };
};

/* ======================================================
   SAVED PHONE
   ====================================================== */

/** The bill ids a prompt target covers, or null when the target is not valid. */
async function targetBillIds({ billId, batchId } = {}) {
  if (batchId) {
    if (!UUID_RE.test(batchId)) return null;
    const batch = await repo.getBatch(batchId);
    return batch ? (batch.bills || []).map((b) => b.bill_id) : null;
  }
  return UUID_RE.test(billId || "") ? [billId] : null;
}

/**
 * The number the target's customer last paid a prompt from (or their profile
 * phone), in full: callers decide what the user may see.
 * The customer is the bills' profile (linked, or the one a typed name or alias
 * belongs to). Bills of several profiles get no suggestion; bills with no
 * profile match other bills typed with the same name.
 * @returns {Promise<{ phone:string, source:'stk'|'profile', usedAt:Date|null }|null>}
 */
async function findSavedPhone(target) {
  const ids = await targetBillIds(target);
  if (!ids?.length) return null;
  const bills = await repo.getBillCustomers(ids);
  if (!bills.length) return null;

  const profiles = new Set();
  const unresolved = new Set();
  for (const b of bills) {
    const id = b.customer_id || (await creditRepo.resolveName(b.name_key));
    if (id) profiles.add(id);
    else if (b.name_key) unresolved.add(b.name_key);
  }
  if (profiles.size > 1) return null;
  const customerId = profiles.size ? [...profiles][0] : null;
  if (!customerId && !unresolved.size) return null;

  const row = await repo.findSavedPhone({ customerId, nameKeys: [...unresolved] });
  const phone = normalizeStkPhone(row?.phone);
  return phone ? { phone, source: row.source, usedAt: row.used_at } : null;
}

/**
 * GET /mpesa/stk/saved-phone?billId= | ?batchId= → the number to suggest.
 * Users who may not see full numbers get it masked; they send it with
 * `useSavedPhone: true` instead of typing it.
 */
exports.getSavedPhone = async (target, context) => {
  const saved = await findSavedPhone(target);
  if (!saved) return { phone: null };
  const full = canSeePhone(context);
  return {
    phone: full ? saved.phone : maskMsisdn(saved.phone),
    masked: !full,
    source: saved.source,
    usedAt: saved.usedAt,
  };
};

/** Swap `useSavedPhone: true` for the saved number itself. */
async function withSavedPhone(input) {
  if (!input?.useSavedPhone) return input;
  const saved = await findSavedPhone(input);
  if (!saved) throw fail("MPESA_STK_INVALID_PHONE", "no saved number for this customer; type one");
  return { ...input, phone: saved.phone, savedPhone: true };
}

/** Configuration, phone and amount checks shared by bill and batch prompts. */
function checkPromptInput(input) {
  const cfg = config();
  if (!cfg.enabled) throw fail("MPESA_STK_DISABLED");
  const problems = configProblems(cfg);
  if (problems.length) {
    logger.error("[KCB STK] Not configured", { problems });
    throw fail("MPESA_STK_NOT_CONFIGURED", problems.join("; "));
  }

  const phone = normalizeStkPhone(input?.phone);
  if (!phone) throw fail("MPESA_STK_INVALID_PHONE");

  const amount = Number(input?.amount);
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
    throw fail("MPESA_STK_INVALID_AMOUNT", `whole shillings from 1 to ${MAX_AMOUNT.toLocaleString()}`);
  }
  return { cfg, phone, amount };
}

/** Refuse when a prompt that would pay one of these bills is already waiting. */
async function assertNoOverlappingPrompt(billIds, exceptBatchId = null) {
  const active = await repo.findActivePromptForBills(billIds, exceptBatchId);
  if (active) {
    throw fail(
      "MPESA_STK_ALREADY_ACTIVE",
      active.batch_id
        ? `a prompt for these bills together (${active.account_ref}) is waiting`
        : `a prompt for bill ${active.account_ref} is waiting`,
    );
  }
}

/**
 * Send a PIN prompt to the customer's phone for (part of) a bill, or for a
 * batch of bills (`batchId`, see createBatch).
 * @param {{ billId?:string, batchId?:string, phone:string, amount:number|string }} input
 */
exports.initiate = async (input, context) => {
  input = await withSavedPhone(input);
  if (input?.batchId) return initiateBatch(input, context);
  const { cfg, phone, amount } = checkPromptInput(input);

  const billId = input?.billId;
  if (!UUID_RE.test(billId || "")) throw fail("MPESA_BILL_NOT_FOUND");

  const bill = await mpesaRepo.getPayableBill(billId);
  if (!bill) throw fail("MPESA_BILL_NOT_FOUND");
  if (!["open", "awaiting_confirmation"].includes(bill.status)) throw fail("MPESA_BILL_NOT_PAYABLE");
  if (amount > Number(bill.payable_amount)) {
    throw fail("MPESA_EXCEEDS_BILL_BALANCE", `bill can take at most ${Number(bill.payable_amount)}`);
  }

  const state = await repo.getBillPromptState(billId);
  if (state?.active) throw fail("MPESA_STK_ALREADY_ACTIVE");
  if (state?.seconds_since_last != null && state.seconds_since_last < RESEND_COOLDOWN_SECONDS) {
    throw fail("MPESA_STK_TOO_SOON", `try again in ${RESEND_COOLDOWN_SECONDS - state.seconds_since_last}s`);
  }
  await assertNoOverlappingPrompt([billId]);

  return sendPrompt({
    cfg,
    context,
    create: (tokenHash) => repo.createRequest({ billId, userId: context.userId, phone, amount, tokenHash }),
    phone,
    amount,
    audit: { bill_id: billId, amount, saved_phone: !!input.savedPhone },
  });
};

/** A batch prompt: the money is split over the batch's open bills. */
async function initiateBatch(input, context) {
  const { cfg, phone, amount } = checkPromptInput(input);

  const batchId = input.batchId;
  if (!UUID_RE.test(batchId || "")) throw fail("MPESA_STK_BATCH_NOT_FOUND");
  const batch = await repo.getBatch(batchId);
  if (!batch) throw fail("MPESA_STK_BATCH_NOT_FOUND");

  const open = batchOpenBills(batch);
  if (!open.length) throw fail("MPESA_BILL_NOT_PAYABLE", "the bills in this batch are settled or closed");
  const payable = Math.floor(open.reduce((t, b) => t + Number(b.payable), 0));
  if (amount > payable) {
    throw fail("MPESA_EXCEEDS_BILL_BALANCE", `these bills can take at most ${payable}`);
  }

  const state = await repo.getBatchPromptState(batchId);
  if (state?.active) throw fail("MPESA_STK_ALREADY_ACTIVE");
  if (state?.seconds_since_last != null && state.seconds_since_last < RESEND_COOLDOWN_SECONDS) {
    throw fail("MPESA_STK_TOO_SOON", `try again in ${RESEND_COOLDOWN_SECONDS - state.seconds_since_last}s`);
  }
  await assertNoOverlappingPrompt(open.map((b) => b.bill_id), batchId);

  return sendPrompt({
    cfg,
    context,
    create: (tokenHash) => repo.createBatchRequest({ batchId, userId: context.userId, phone, amount, tokenHash }),
    phone,
    amount,
    audit: { batch_id: batchId, bill_ids: open.map((b) => b.bill_id), amount, saved_phone: !!input.savedPhone },
  });
}

/** Create the prompt row, push it to KCB and record the outcome. */
async function sendPrompt({ cfg, context, create, phone, amount, audit }) {
  const token = newCallbackToken(tokenLength(cfg.callbackBase));
  let row;
  try {
    row = await create(hashToken(token));
    if (!row) throw fail("MPESA_BILL_NOT_FOUND");
  } catch (err) {
    if (err.code === "23505" && /one_active_per_(bill|batch)/.test(err.constraint || err.message)) {
      throw fail("MPESA_STK_ALREADY_ACTIVE");
    }
    throw err;
  }

  try {
    const sent = await buni.stkPush({
      phone,
      amount,
      invoiceNumber: `${cfg.till}${cfg.separator}${row.account_ref}`,
      callbackUrl: `${cfg.callbackBase}/${token}`,
      description: cfg.description,
      messageId: `${row.account_ref}-${Date.now()}`,
    });
    await repo.markSent(row.id, sent);
  } catch (err) {
    if (err instanceof buni.BuniError && err.kind === "timeout") {
      // KCB may still have sent the prompt; the callback (or the sweeper) decides.
      logger.warn("[KCB STK] Push timed out; waiting for a callback", { id: row.id, ref: row.account_ref });
      await repo.markUnconfirmed(row.id, "KCB did not confirm the request");
    } else {
      logger.error("[KCB STK] Push failed", { id: row.id, ref: row.account_ref, kind: err.kind, error: err.message });
      await repo.markRequestFailed(row.id, { desc: err.message, response: err.response });
      throw fail("MPESA_STK_REQUEST_FAILED", err.message);
    }
  }

  try {
    await auditRepo.log({
      entity: "mpesa_stk_requests",
      entity_id: row.id,
      action: "STK_PUSH_SENT",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: { ...audit, account_ref: row.account_ref },
    });
  } catch (err) {
    logger.error("[KCB STK] Audit log failed", { id: row.id, error: err.message });
  }

  return toDto(await repo.getRequest(row.id), context);
}

/* ======================================================
   BATCHES
   ====================================================== */

/** The batch's bills that can still take money. */
const batchOpenBills = (batch) =>
  (batch.bills || []).filter((b) => ["open", "awaiting_confirmation"].includes(b.status) && Number(b.payable) > 0);

function batchDto(batch, prompts, context) {
  const open = batchOpenBills(batch);
  return {
    id: batch.id,
    reference: batch.reference,
    customerName: batch.customer_name,
    total: Number(batch.total),
    payable: Math.round(open.reduce((t, b) => t + Number(b.payable), 0) * 100) / 100,
    createdAt: batch.created_at,
    bills: (batch.bills || []).map((b) => ({
      billId: b.bill_id,
      invoiceNumber: b.invoice_number,
      customerName: b.customer_name,
      status: b.status,
      amountAtStart: Number(b.amount),
      payable: Number(b.payable),
    })),
    prompts: (prompts || []).map((r) => toDto(r, context)),
  };
}

/**
 * POST /mpesa/stk/batches { billIds } → a batch with its temporary reference.
 * The same bills opened again within BATCH_REUSE_HOURS, with no paid prompt
 * yet, get the same batch (and reference) back.
 */
exports.createBatch = async (input, context) => {
  const ids = [...new Set((Array.isArray(input?.billIds) ? input.billIds : []).filter((id) => UUID_RE.test(id || "")))];
  if (ids.length < 2) throw fail("MPESA_STK_BATCH_INVALID", "choose at least two bills");
  if (ids.length > MAX_BATCH_BILLS) throw fail("MPESA_STK_BATCH_INVALID", `at most ${MAX_BATCH_BILLS} bills at once`);

  let batch = await repo.findReusableBatch(ids, BATCH_REUSE_HOURS);
  let created = false;
  if (!batch) {
    batch = await repo.createBatch({ billIds: ids, userId: context.userId });
    if (!batch) throw fail("MPESA_STK_BATCH_INVALID", "fewer than two of these bills still have a balance");
    created = true;
  }

  if (created) {
    try {
      await auditRepo.log({
        entity: "mpesa_stk_batches",
        entity_id: batch.id,
        action: "STK_BATCH_CREATED",
        performed_by: context.userId,
        correlation_id: context.correlationId,
        metadata: { reference: batch.reference, bill_ids: batch.bills.map((b) => b.bill_id), total: batch.total },
      });
    } catch (err) {
      logger.error("[KCB STK] Audit log failed", { batch: batch.id, error: err.message });
    }
  }
  return batchDto(batch, await repo.listForBatch(batch.id), context);
};

/** GET /mpesa/stk/batches/:id */
exports.getBatch = async (id, context) => {
  if (!UUID_RE.test(id || "")) throw fail("MPESA_STK_BATCH_NOT_FOUND");
  const batch = await repo.getBatch(id);
  if (!batch) throw fail("MPESA_STK_BATCH_NOT_FOUND");
  return batchDto(batch, await repo.listForBatch(id), context);
};

exports.getRequest = async (id, context) => {
  if (!UUID_RE.test(id || "")) throw fail("MPESA_STK_NOT_FOUND");
  const row = await repo.getRequest(id);
  if (!row) throw fail("MPESA_STK_NOT_FOUND");
  return toDto(row, context);
};

/** GET /mpesa/stk?billId= | ?batchId= → latest prompts, newest first. */
exports.listForBill = async (billId, context, batchId = null) => {
  if (batchId) {
    if (!UUID_RE.test(batchId)) throw fail("MPESA_STK_BATCH_NOT_FOUND");
    return (await repo.listForBatch(batchId)).map((r) => toDto(r, context));
  }
  if (!UUID_RE.test(billId || "")) throw fail("MPESA_BILL_NOT_FOUND");
  const rows = await repo.listForBill(billId);
  return rows.map((r) => toDto(r, context));
};

/* ======================================================
   KCB CALLBACK (public)
   ====================================================== */

/**
 * Record KCB's result for a prompt. Unknown tokens and malformed bodies are
 * logged and ignored (the caller still answers 200 so KCB stops retrying).
 * @returns {Promise<object|null>} the database result, or null when ignored
 */
exports.handleCallback = async ({ token, body, correlationId }) => {
  if (!TOKEN_RE.test(token || "")) {
    logger.warn("[KCB STK] Callback with malformed token ignored", { correlationId });
    return null;
  }
  const req = await repo.getByTokenHash(hashToken(token));
  if (!req) {
    logger.warn("[KCB STK] Callback for unknown token ignored", { correlationId });
    return null;
  }

  const cb = body?.Body?.stkCallback;
  const resultCode = Number(cb?.ResultCode);
  if (!cb || cb.ResultCode === undefined || Number.isNaN(resultCode)) {
    logger.warn("[KCB STK] Callback without Body.stkCallback.ResultCode ignored", { id: req.id, correlationId });
    return null;
  }

  const items = Object.fromEntries(
    (Array.isArray(cb.CallbackMetadata?.Item) ? cb.CallbackMetadata.Item : [])
      .filter((i) => i && i.Name)
      .map((i) => [i.Name, i.Value]),
  );
  const amount = Number(items.Amount);
  const receipt = items.MpesaReceiptNumber ? String(items.MpesaReceiptNumber).trim() : null;
  const rawPhone = items.PhoneNumber == null ? null : String(items.PhoneNumber);

  const result = await repo.applyCallback({
    requestId: req.id,
    merchantRequestId: cb.MerchantRequestID ? String(cb.MerchantRequestID) : null,
    checkoutRequestId: typeof cb.CheckoutRequestID === "string" ? cb.CheckoutRequestID : null,
    resultCode,
    resultDesc: cb.ResultDesc ? String(cb.ResultDesc).slice(0, 500) : null,
    receipt,
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    phone: normalizeStkPhone(rawPhone) || rawPhone,
    paidAt: parseKcbTimestamp(items.TransactionDate),
    raw: body,
  });

  const log = result?.problem || result?.applied === false ? logger.warn : logger.info;
  log.call(logger, "[KCB STK] Callback", { id: req.id, resultCode, receipt, result, correlationId });

  try {
    await auditRepo.log({
      entity: "mpesa_stk_requests",
      entity_id: req.id,
      action: "STK_CALLBACK",
      performed_by: null,
      correlation_id: correlationId,
      metadata: { result_code: resultCode, receipt, result },
    });
  } catch (err) {
    logger.error("[KCB STK] Audit log failed", { id: req.id, error: err.message });
  }

  return result;
};

/* ======================================================
   SWEEPER + IPN LINK
   ====================================================== */

/** Mark prompts with no answer after PROMPT_TIMEOUT_SECONDS as "no response". */
exports.expireStale = async () => {
  const count = await repo.expireStale(PROMPT_TIMEOUT_SECONDS);
  if (count > 0) logger.info("[KCB STK] Prompts expired with no response", { count });
  return count;
};

/** Called by the IPN handler for each new till notification. */
exports.linkIpn = (txnId) => repo.linkIpn(txnId);

exports._internal = {
  normalizeStkPhone,
  findSavedPhone,
  newCallbackToken,
  tokenLength,
  hashToken,
  parseKcbTimestamp,
  configProblems,
  statusText,
  toDto,
  PROMPT_TIMEOUT_SECONDS,
  RESEND_COOLDOWN_SECONDS,
  batchOpenBills,
};
