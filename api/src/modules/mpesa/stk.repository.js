const pool = require("../../config/db");

const COLUMNS = `
  r.id, r.bill_id, r.batch_id, r.requested_by, r.phone, r.amount, r.account_ref,
  r.merchant_request_id, r.checkout_request_id, r.status, r.result_code,
  r.result_desc, r.mpesa_receipt, r.paid_amount, r.paid_at, r.paid_via,
  r.mpesa_transaction_id, r.problem, r.created_at, r.updated_at,
  COALESCE(b.customer_name, sb.customer_name) AS bill_name, sb.reference AS batch_reference,
  p.name AS requested_by_name`;

const FROM = `
  FROM mpesa_stk_requests r
  LEFT JOIN bills b              ON b.id = r.bill_id
  LEFT JOIN mpesa_stk_batches sb ON sb.id = r.batch_id
  LEFT JOIN profiles p           ON p.id = r.requested_by`;

exports.getRequest = async (id) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} ${FROM} WHERE r.id = $1`, [id]);
  return rows[0] || null;
};

exports.getByTokenHash = async (hash) => {
  const { rows } = await pool.query(
    `SELECT id, phone, amount, status, merchant_request_id
     FROM mpesa_stk_requests WHERE callback_token_hash = $1`,
    [hash],
  );
  return rows[0] || null;
};

exports.listForBill = async (billId, limit = 10) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} ${FROM} WHERE r.bill_id = $1 ORDER BY r.created_at DESC LIMIT $2`,
    [billId, limit],
  );
  return rows;
};

/** Seconds since the last prompt for this bill, and whether one is in flight. */
exports.getBillPromptState = async (billId) => {
  const { rows } = await pool.query(
    `SELECT EXTRACT(EPOCH FROM now() - MAX(created_at))::int AS seconds_since_last,
            BOOL_OR(status IN ('pending', 'waiting'))      AS active
     FROM mpesa_stk_requests WHERE bill_id = $1`,
    [billId],
  );
  return rows[0];
};

/**
 * Create the prompt row. Its account reference is the bill's invoice number
 * (printed on the receipt), so it shows on the customer's M-Pesa SMS.
 * @returns {Promise<{ id:string, account_ref:string }>}
 */
exports.createRequest = async ({ billId, userId, phone, amount, tokenHash }) => {
  const { rows } = await pool.query(
    `INSERT INTO mpesa_stk_requests (bill_id, requested_by, phone, amount, account_ref, callback_token_hash)
     SELECT $1, $2, $3, $4, b.invoice_number, $5 FROM bills b WHERE b.id = $1
     RETURNING id, account_ref`,
    [billId, userId, phone, amount, tokenHash],
  );
  return rows[0];
};

exports.markSent = async (id, { merchantRequestId, checkoutRequestId, statusMessage, request, response }) => {
  await pool.query(
    `UPDATE mpesa_stk_requests
     SET status = CASE WHEN status = 'pending' THEN 'waiting' ELSE status END,
         merchant_request_id = COALESCE(merchant_request_id, $2),
         checkout_request_id = COALESCE(checkout_request_id, $3),
         result_desc = COALESCE(result_desc, $4),
         raw_request = $5::jsonb, raw_response = $6::jsonb, updated_at = now()
     WHERE id = $1`,
    [id, merchantRequestId, checkoutRequestId, statusMessage,
     JSON.stringify(request ?? null), JSON.stringify(response ?? null)],
  );
};

/** KCB answered "no" (or could not be reached): the prompt was not sent. */
exports.markRequestFailed = async (id, { desc, request, response }) => {
  await pool.query(
    `UPDATE mpesa_stk_requests
     SET status = 'request_failed', result_desc = $2,
         raw_request = $3::jsonb, raw_response = $4::jsonb, updated_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [id, desc, JSON.stringify(request ?? null), JSON.stringify(response ?? null)],
  );
};

/** We don't know whether KCB sent the prompt (timeout): wait for a callback. */
exports.markUnconfirmed = async (id, desc) => {
  await pool.query(
    `UPDATE mpesa_stk_requests
     SET status = CASE WHEN status = 'pending' THEN 'waiting' ELSE status END,
         result_desc = COALESCE(result_desc, $2), updated_at = now()
     WHERE id = $1`,
    [id, desc],
  );
};

exports.applyCallback = async (p) => {
  const { rows } = await pool.query(
    `SELECT apply_mpesa_stk_callback($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb) AS result`,
    [p.requestId, p.merchantRequestId, p.checkoutRequestId, p.resultCode, p.resultDesc,
     p.receipt, p.amount, p.phone, p.paidAt, JSON.stringify(p.raw)],
  );
  return rows[0].result;
};

exports.linkIpn = async (txnId) => {
  const { rows } = await pool.query("SELECT link_mpesa_ipn_to_stk($1) AS result", [txnId]);
  return rows[0].result;
};

exports.expireStale = async (afterSeconds) => {
  const { rows } = await pool.query(
    "SELECT expire_mpesa_stk_requests(make_interval(secs => $1)) AS count",
    [afterSeconds],
  );
  return rows[0].count;
};

/* ======================================================
   BATCHES: one prompt for several bills of a customer
   (migration 20261205_001)
   ====================================================== */

const BATCH_SQL = `
  SELECT sb.id, sb.reference, sb.customer_name, sb.total, sb.created_by, sb.created_at,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'bill_id', bb.bill_id, 'position', bb.position, 'amount', bb.amount,
                    'invoice_number', b.invoice_number, 'customer_name', b.customer_name,
                    'status', b.status, 'payable', bt.payable_amount)
                  ORDER BY bb.position)
           FROM mpesa_stk_batch_bills bb
           JOIN bills b        ON b.id = bb.bill_id
           JOIN bill_totals bt ON bt.bill_id = bb.bill_id
           WHERE bb.batch_id = sb.id), '[]'::json) AS bills
  FROM mpesa_stk_batches sb`;

exports.getBatch = async (id) => {
  const { rows } = await pool.query(`${BATCH_SQL} WHERE sb.id = $1`, [id]);
  return rows[0] || null;
};

/**
 * A recent batch for exactly these bills with no paid prompt yet: opening the
 * group again keeps its reference instead of issuing a new one.
 */
exports.findReusableBatch = async (billIds, maxAgeHours) => {
  const { rows } = await pool.query(
    `${BATCH_SQL}
     WHERE sb.created_at > now() - make_interval(hours => $2)
       AND NOT EXISTS (SELECT 1 FROM mpesa_stk_requests r WHERE r.batch_id = sb.id AND r.status = 'paid')
       AND (SELECT array_agg(bb.bill_id ORDER BY bb.bill_id) FROM mpesa_stk_batch_bills bb WHERE bb.batch_id = sb.id)
           = (SELECT array_agg(x ORDER BY x) FROM unnest($1::uuid[]) x)
     ORDER BY sb.created_at DESC
     LIMIT 1`,
    [billIds, maxAgeHours],
  );
  return rows[0] || null;
};

/**
 * Create a batch for open bills that can still take money, oldest first.
 * Returns null when fewer than two such bills are left.
 */
exports.createBatch = async ({ billIds, userId }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: bills } = await client.query(
      `SELECT b.id, b.customer_name, bt.payable_amount
       FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
       WHERE b.id = ANY($1::uuid[])
         AND b.status IN ('open', 'awaiting_confirmation')
         AND bt.payable_amount > 0
       ORDER BY b.created_at, b.id`,
      [billIds],
    );
    if (bills.length < 2) {
      await client.query("ROLLBACK");
      return null;
    }
    const total = bills.reduce((t, b) => t + Number(b.payable_amount), 0);
    const { rows } = await client.query(
      `INSERT INTO mpesa_stk_batches (customer_name, total, created_by) VALUES ($1, $2, $3) RETURNING id`,
      [bills[0].customer_name, total, userId],
    );
    const id = rows[0].id;
    for (const [i, b] of bills.entries()) {
      await client.query(
        "INSERT INTO mpesa_stk_batch_bills (batch_id, bill_id, position, amount) VALUES ($1, $2, $3, $4)",
        [id, b.id, i + 1, b.payable_amount],
      );
    }
    await client.query("COMMIT");
    return exports.getBatch(id);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

/** Seconds since the batch's last prompt, and whether one is in flight. */
exports.getBatchPromptState = async (batchId) => {
  const { rows } = await pool.query(
    `SELECT EXTRACT(EPOCH FROM now() - MAX(created_at))::int AS seconds_since_last,
            BOOL_OR(status IN ('pending', 'waiting'))      AS active
     FROM mpesa_stk_requests WHERE batch_id = $1`,
    [batchId],
  );
  return rows[0];
};

/**
 * A prompt in flight that would pay any of these bills: for the bill itself,
 * or for a batch it is in. `exceptBatchId` leaves out that batch's prompts.
 */
exports.findActivePromptForBills = async (billIds, exceptBatchId = null) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.account_ref, r.bill_id, r.batch_id
     FROM mpesa_stk_requests r
     WHERE r.status IN ('pending', 'waiting')
       AND (r.bill_id = ANY($1::uuid[])
            OR r.batch_id IN (SELECT bb.batch_id FROM mpesa_stk_batch_bills bb WHERE bb.bill_id = ANY($1::uuid[])))
       AND r.batch_id IS DISTINCT FROM $2
     LIMIT 1`,
    [billIds, exceptBatchId],
  );
  return rows[0] || null;
};

exports.createBatchRequest = async ({ batchId, userId, phone, amount, tokenHash }) => {
  const { rows } = await pool.query(
    `INSERT INTO mpesa_stk_requests (batch_id, requested_by, phone, amount, account_ref, callback_token_hash)
     SELECT $1, $2, $3, $4, sb.reference, $5 FROM mpesa_stk_batches sb WHERE sb.id = $1
     RETURNING id, account_ref`,
    [batchId, userId, phone, amount, tokenHash],
  );
  return rows[0];
};

exports.listForBatch = async (batchId, limit = 10) => {
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} ${FROM} WHERE r.batch_id = $1 ORDER BY r.created_at DESC LIMIT $2`,
    [batchId, limit],
  );
  return rows;
};

/* ======================================================
   SAVED PHONE: the number a customer last paid a prompt from
   ====================================================== */

/** Who these bills are for: { id, customer_id, name_key } per bill. */
exports.getBillCustomers = async (billIds) => {
  const { rows } = await pool.query(
    `SELECT id, customer_id, lower(btrim(customer_name)) AS name_key
     FROM bills WHERE id = ANY($1::uuid[])`,
    [billIds],
  );
  return rows;
};

/**
 * The phone of the customer's most recent paid prompt, on a bill or a batch.
 * With a profile, the customer's bills are those linked to it plus unlinked
 * bills typed with its name or an alias (as for the credit score); without one,
 * unlinked bills typed with one of `nameKeys`. Falls back to the profile's
 * phone when no prompt was ever paid.
 * @returns {Promise<{ phone:string, source:'stk'|'profile', used_at:Date|null }|null>}
 */
exports.findSavedPhone = async ({ customerId = null, nameKeys = [] }) => {
  const { rows } = await pool.query(
    `WITH keys AS (
       SELECT unnest($2::text[]) AS k
       UNION SELECT lower(btrim(name)) FROM customers WHERE id = $1
       UNION SELECT alias_key FROM customer_aliases WHERE customer_id = $1
     ),
     cust_bills AS (
       SELECT b.id FROM bills b
       WHERE ($1::uuid IS NOT NULL AND b.customer_id = $1)
          OR (b.customer_id IS NULL AND lower(btrim(b.customer_name)) IN (SELECT k FROM keys WHERE k <> ''))
     ),
     last_paid AS (
       SELECT r.phone, COALESCE(r.paid_at, r.updated_at) AS used_at
       FROM mpesa_stk_requests r
       WHERE r.status = 'paid'
         AND (r.bill_id IN (SELECT id FROM cust_bills)
              OR r.batch_id IN (SELECT bb.batch_id FROM mpesa_stk_batch_bills bb
                                WHERE bb.bill_id IN (SELECT id FROM cust_bills)))
       ORDER BY COALESCE(r.paid_at, r.updated_at) DESC
       LIMIT 1
     )
     SELECT phone, 'stk' AS source, used_at FROM last_paid
     UNION ALL
     SELECT c.phone, 'profile', NULL FROM customers c
     WHERE c.id = $1 AND NULLIF(btrim(c.phone), '') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM last_paid)`,
    [customerId, nameKeys],
  );
  return rows[0] || null;
};
