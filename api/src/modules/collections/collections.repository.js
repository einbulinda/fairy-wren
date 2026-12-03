const pool = require("../../config/db");

/*
 * Dates are always returned as 'YYYY-MM-DD' text: node-postgres turns a
 * DATE into a JS Date at local midnight, which shifts it a day in UTC.
 */

/** Business day "now" and the policy settings. */
exports.getClock = async () => {
  const { rows } = await pool.query(
    `SELECT business_date(now())::text AS business_date,
            (business_date(now()) - 1)::text AS previous_date,
            to_char(now() AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') AS now_time,
            (SELECT json_object_agg(key, value) FROM settings
              WHERE key IN ('collection_checkpoint_mode', 'collection_cutoff_date', 'collection_max_days',
                            'collection_extension_max_days', 'business_day_start', 'business_day_end')) AS settings`,
  );
  return rows[0];
};

exports.getUser = async (userId) => {
  const { rows } = await pool.query(
    `SELECT id, name, role, credit_limit, credit_limit_revoked_at, credit_limit_revoked_reason
     FROM profiles WHERE id = $1`,
    [userId],
  );
  return rows[0] || null;
};

const CHECKPOINT_SQL = `
  SELECT c.id, c.user_id, c.business_date::text AS business_date, c.status, c.total_outstanding,
         c.credit_limit, c.over_limit, c.has_extension, c.has_lapsed, c.mode, c.submitted_at,
         c.decided_at, c.decision_note,
         CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS decided_by,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id', p.id, 'bill_id', p.bill_id, 'kind', p.kind, 'reason', p.reason,
                    'promised_date', p.promised_date::text, 'due_date', p.due_date::text,
                    'outstanding', p.outstanding, 'status', p.status,
                    'decision_note', p.decision_note,
                    'invoice_number', b.invoice_number, 'customer_name', b.customer_name)
                  ORDER BY b.created_at)
           FROM collection_plans p JOIN bills b ON b.id = p.bill_id
           WHERE p.checkpoint_id = c.id), '[]'::json) AS plans
  FROM collection_checkpoints c
  LEFT JOIN profiles d ON d.id = c.decided_by`;

exports.getCheckpoint = async (userId, businessDate) => {
  const { rows } = await pool.query(`${CHECKPOINT_SQL} WHERE c.user_id = $1 AND c.business_date = $2`, [
    userId,
    businessDate,
  ]);
  return rows[0] || null;
};

exports.getCheckpointById = async (id) => {
  const { rows } = await pool.query(`${CHECKPOINT_SQL} WHERE c.id = $1`, [id]);
  return rows[0] || null;
};

/** Every bill of a business day (all staff): the handover summary. */
exports.listBusinessDayBills = async (businessDate) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            ow.name AS owner_name, b.owner_id, cu.name AS entered_by,
            bt.total, bt.amount_paid, bt.pending_amount, bt.balance_due
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     LEFT JOIN profiles ow ON ow.id = b.owner_id
     LEFT JOIN profiles cu ON cu.id = b.created_by
     WHERE business_date(b.created_at) = $1::date
       AND b.status NOT IN ('void', 'cancelled')
     ORDER BY b.created_at`,
    [businessDate],
  );
  return rows;
};

/**
 * Open bills a user owns (any day), with what they owe, when they are due
 * and the latest plan / M-Pesa prompt.
 */
exports.listOwnedOpenBills = async (userId) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            business_date(b.created_at)::text AS business_date,
            bill_collection_base_due(b.created_at)::text AS base_due,
            b.collection_extended_until::text AS extended_until,
            bt.total, bt.amount_paid, bt.pending_amount, bt.balance_due, bt.payable_amount,
            (SELECT json_build_object('status', r.status, 'at', r.created_at)
               FROM mpesa_stk_requests r WHERE r.bill_id = b.id
              ORDER BY r.created_at DESC LIMIT 1) AS last_prompt,
            (SELECT json_build_object('kind', p.kind, 'reason', p.reason, 'promised_date', p.promised_date::text,
                                      'status', p.status, 'at', p.created_at)
               FROM collection_plans p WHERE p.bill_id = b.id
              ORDER BY p.created_at DESC LIMIT 1) AS last_plan
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     WHERE b.owner_id = $1
       AND b.status IN ('open', 'awaiting_confirmation')
     ORDER BY b.created_at`,
    [userId],
  );
  return rows;
};

/**
 * Save a user's checkpoint for the day with its plans, replacing an earlier
 * pending or rejected submission. Returns the checkpoint id.
 */
exports.saveCheckpoint = async (cp, plans) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `INSERT INTO collection_checkpoints
         (user_id, business_date, status, total_outstanding, credit_limit, over_limit,
          has_extension, has_lapsed, mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, business_date) DO UPDATE SET
         status = EXCLUDED.status, total_outstanding = EXCLUDED.total_outstanding,
         credit_limit = EXCLUDED.credit_limit, over_limit = EXCLUDED.over_limit,
         has_extension = EXCLUDED.has_extension, has_lapsed = EXCLUDED.has_lapsed,
         mode = EXCLUDED.mode, submitted_at = now(),
         decided_by = NULL, decided_at = NULL, decision_note = NULL
       WHERE collection_checkpoints.status IN ('pending', 'rejected')
       RETURNING id`,
      [cp.userId, cp.businessDate, cp.status, cp.totalOutstanding, cp.creditLimit, cp.overLimit,
        cp.hasExtension, cp.hasLapsed, cp.mode],
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return null; // already settled for the day
    }
    const id = rows[0].id;
    await client.query("DELETE FROM collection_plans WHERE checkpoint_id = $1", [id]);
    for (const p of plans) {
      await client.query(
        `INSERT INTO collection_plans
           (checkpoint_id, bill_id, owner_id, kind, reason, promised_date, due_date, outstanding, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, p.billId, cp.userId, p.kind, p.reason, p.promisedDate, p.dueDate, p.outstanding, p.status],
      );
    }
    await client.query("COMMIT");
    return id;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

/** A pending checkpoint that no longer needs an Owner (debt paid down): approve it. */
exports.autoApprovePending = async (checkpointId) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      `UPDATE collection_checkpoints
       SET status = 'auto_approved', over_limit = false, decided_at = now(),
           decision_note = 'within limit after payments'
       WHERE id = $1 AND status = 'pending'`,
      [checkpointId],
    );
    if (rowCount) {
      await client.query(
        `UPDATE collection_plans SET status = 'auto_approved', decided_at = now()
         WHERE checkpoint_id = $1 AND status = 'pending' AND kind = 'plan'`,
        [checkpointId],
      );
    }
    await client.query("COMMIT");
    return rowCount > 0;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};
