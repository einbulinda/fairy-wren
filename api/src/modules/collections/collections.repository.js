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
              WHERE key IN ('collection_checkpoint_mode', 'collection_trial_end_date', 'collection_cutoff_date',
                            'collection_max_days', 'collection_extension_max_days',
                            'business_day_start', 'business_day_end')) AS settings`,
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

/**
 * Every bill of a business day (all staff): the handover summary. A
 * written-off bill is listed but owes nothing (the debt left the books).
 */
exports.listBusinessDayBills = async (businessDate) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            ow.name AS owner_name, b.owner_id, cu.name AS entered_by,
            bt.total, bt.amount_paid,
            CASE WHEN b.status = 'written_off' THEN 0 ELSE bt.pending_amount END AS pending_amount,
            CASE WHEN b.status = 'written_off' THEN 0 ELSE bt.balance_due END AS balance_due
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
 * and the latest plan / M-Pesa prompt. Bills management has taken over
 * (bill_collection_assignments) are left out.
 */
exports.listOwnedOpenBills = async (userId) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            business_date(b.created_at)::text AS business_date,
            bill_collection_base_due(b.created_at)::text AS base_due,
            b.collection_extended_until::text AS extended_until,
            bt.total, bt.amount_paid, bt.pending_amount, bt.balance_due, bt.payable_amount,
            (SELECT json_build_object('status', r.status, 'at', r.created_at)
               FROM mpesa_stk_requests r
              WHERE r.bill_id = b.id
                 OR r.batch_id IN (SELECT bb.batch_id FROM mpesa_stk_batch_bills bb WHERE bb.bill_id = b.id)
              ORDER BY r.created_at DESC LIMIT 1) AS last_prompt,
            (SELECT json_build_object('kind', p.kind, 'reason', p.reason, 'promised_date', p.promised_date::text,
                                      'status', p.status, 'at', p.created_at)
               FROM collection_plans p WHERE p.bill_id = b.id
              ORDER BY p.created_at DESC LIMIT 1) AS last_plan,
            (SELECT json_build_object('id', t.id, 'to_user', json_build_object('id', tu.id, 'name', tu.name),
                                      'requested_by', json_build_object('id', rq.id, 'name', rq.name),
                                      'note', t.note, 'created_at', t.created_at)
               FROM bill_owner_transfers t
               JOIN profiles tu ON tu.id = t.to_owner
               JOIN profiles rq ON rq.id = t.requested_by
              WHERE t.bill_id = b.id AND t.status = 'pending'
              LIMIT 1) AS pending_transfer,
            (SELECT count(*)::int FROM bill_owner_transfers tc
              WHERE tc.bill_id = b.id AND tc.status IN ('accepted', 'approved')) AS transfer_count
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     WHERE b.owner_id = $1
       AND b.status IN ('open', 'awaiting_confirmation')
       -- Management took these over (ERP → Collections): not the user's to plan.
       AND NOT EXISTS (SELECT 1 FROM bill_collection_assignments a
                        WHERE a.bill_id = b.id AND a.released_at IS NULL)
     ORDER BY b.created_at`,
    [userId],
  );
  return rows;
};

/**
 * Save a user's checkpoint for the day with its plans, replacing an earlier
 * pending, rejected or partial (trial) submission. Returns the checkpoint id.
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
       WHERE collection_checkpoints.status IN ('pending', 'rejected', 'partial')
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

/* ======================================================
   OWNER APPROVAL (ERP)
   ====================================================== */

/**
 * Checkpoints for the Owners: waiting ones, or a decided status, newest
 * first, with the user, each plan's bill as it stands now, and the user's
 * record over the last 30 business days.
 */
exports.listForApproval = async ({ statuses, limit }) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.user_id, c.business_date::text AS business_date, c.status, c.total_outstanding,
            c.credit_limit, c.over_limit, c.has_extension, c.has_lapsed, c.mode, c.submitted_at,
            c.decided_at, c.decision_note,
            json_build_object('id', u.id, 'name', u.name, 'role', u.role,
                              'credit_limit', u.credit_limit,
                              'revoked', u.credit_limit_revoked_at IS NOT NULL) AS "user",
            CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS decided_by,
            COALESCE((
              SELECT json_agg(json_build_object(
                       'id', p.id, 'bill_id', p.bill_id, 'kind', p.kind, 'reason', p.reason,
                       'promised_date', p.promised_date::text, 'due_date', p.due_date::text,
                       'outstanding', p.outstanding, 'status', p.status, 'decision_note', p.decision_note,
                       'invoice_number', b.invoice_number, 'customer_name', b.customer_name,
                       'bill_status', b.status, 'owed_now', bt.payable_amount,
                       'opened', business_date(b.created_at)::text)
                     ORDER BY b.customer_name, b.created_at)
              FROM collection_plans p
              JOIN bills b ON b.id = p.bill_id
              JOIN bill_totals bt ON bt.bill_id = b.id
              WHERE p.checkpoint_id = c.id), '[]'::json) AS plans,
            (SELECT json_build_object(
                      'checkpoints', count(*),
                      'approved', count(*) FILTER (WHERE h.status IN ('approved', 'auto_approved', 'cleared')),
                      'rejected', count(*) FILTER (WHERE h.status = 'rejected'),
                      'over_limit', count(*) FILTER (WHERE h.over_limit),
                      'extensions', count(*) FILTER (WHERE h.has_extension))
               FROM collection_checkpoints h
              WHERE h.user_id = c.user_id AND h.id <> c.id
                AND h.business_date >= c.business_date - 30) AS history
     FROM collection_checkpoints c
     JOIN profiles u ON u.id = c.user_id
     LEFT JOIN profiles d ON d.id = c.decided_by
     WHERE c.status = ANY($1)
     ORDER BY c.submitted_at DESC
     LIMIT $2`,
    [statuses, limit],
  );
  return rows;
};

exports.countPending = async () => {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM collection_checkpoints WHERE status = 'pending'");
  return rows[0].n;
};

/**
 * An Owner's decision. First decision wins: only a pending checkpoint is
 * changed. `decisions` maps plan id → 'approved' | 'rejected' for every
 * pending plan. Approved extensions move the bill's due date (once).
 * The checkpoint is approved when no plan is rejected, otherwise rejected
 * (the user then submits again).
 * @returns {Promise<{status: string, extended: number}|null>} null if no longer pending
 */
exports.decide = async ({ checkpointId, ownerId, decisions, note }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: cps } = await client.query(
      "SELECT id, status FROM collection_checkpoints WHERE id = $1 FOR UPDATE",
      [checkpointId],
    );
    if (!cps[0] || cps[0].status !== "pending") {
      await client.query("ROLLBACK");
      return null;
    }

    const { rows: plans } = await client.query(
      "SELECT id, bill_id, kind, promised_date::text AS promised_date, status FROM collection_plans WHERE checkpoint_id = $1",
      [checkpointId],
    );

    let rejected = 0;
    let extended = 0;
    for (const p of plans) {
      if (p.status !== "pending") continue;
      const decision = decisions[p.id] === "rejected" ? "rejected" : "approved";
      if (decision === "rejected") rejected += 1;
      await client.query(
        `UPDATE collection_plans SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
         WHERE id = $1`,
        [p.id, decision, ownerId, decision === "rejected" ? note : null],
      );
      if (decision === "approved" && p.kind === "extension" && p.promised_date) {
        const { rowCount } = await client.query(
          `UPDATE bills SET collection_extended_until = $2::date, updated_at = now()
           WHERE id = $1 AND collection_extended_until IS NULL`,
          [p.bill_id, p.promised_date],
        );
        extended += rowCount;
      }
    }

    const status = rejected > 0 ? "rejected" : "approved";
    await client.query(
      `UPDATE collection_checkpoints SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
       WHERE id = $1`,
      [checkpointId, status, ownerId, note],
    );
    await client.query("COMMIT");
    return { status, extended, rejected };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

/* ======================================================
   LAPSES, LIMITS AND RECOVERIES (stage 5)
   ====================================================== */

/** Run the lapse rules (one user, or everyone). Returns what changed per user. */
exports.enforceLapses = async (userId = null) => {
  const { rows } = await pool.query("SELECT enforce_collection_lapses($1) AS result", [userId]);
  return rows[0].result || [];
};

/**
 * The checkpoint mode in force today: 'record' becomes 'enforce' once the
 * trial end date (collection_trial_end_date) has passed.
 */
exports.getMode = async () => {
  const { rows } = await pool.query(
    `SELECT COALESCE(m.value, 'record') AS mode, t.value AS trial_end, business_date(now())::text AS today
     FROM (SELECT 1) one
     LEFT JOIN settings m ON m.key = 'collection_checkpoint_mode'
     LEFT JOIN settings t ON t.key = 'collection_trial_end_date'`,
  );
  const { mode, trial_end: trialEnd, today } = rows[0] || {};
  if (mode === "record" && /^\d{4}-\d{2}-\d{2}$/.test(trialEnd || "") && today > trialEnd) return "enforce";
  return mode || "record";
};

/**
 * Restore a revoked limit (optionally with a new amount). Returns the user and
 * how many lapsed bills are still not covered by a confirmed recovery (they
 * will revoke the limit again at the next check).
 */
exports.restoreLimit = async ({ userId, creditLimit }) => {
  const { rows } = await pool.query(
    `UPDATE profiles
     SET credit_limit_revoked_at = NULL, credit_limit_revoked_reason = NULL, credit_limit_revoked_by = NULL,
         credit_limit = COALESCE($2, credit_limit)
     WHERE id = $1
     RETURNING id, name, role, credit_limit`,
    [userId, creditLimit ?? null],
  );
  if (!rows[0]) return null;
  const { rows: left } = await pool.query(
    `SELECT count(*)::int AS n
     FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
     WHERE b.owner_id = $1 AND b.status IN ('open', 'awaiting_confirmation') AND bt.payable_amount >= 1
       AND business_date(now()) > bill_collection_final_deadline(b.created_at, b.collection_extended_until)
       AND NOT EXISTS (SELECT 1 FROM staff_debt_recoveries r
                        WHERE r.bill_id = b.id AND r.status IN ('confirmed', 'deducted'))`,
    [userId],
  );
  return { user: rows[0], uncoveredLapsed: left[0].n };
};

exports.listRecoveries = async ({ statuses, limit }) => {
  const { rows } = await pool.query(
    `SELECT r.id, r.status, r.amount, r.reason, r.deadline::text AS deadline, r.payroll_period, r.note,
            r.created_at, r.decided_at,
            json_build_object('id', u.id, 'name', u.name, 'role', u.role,
                              'revoked', u.credit_limit_revoked_at IS NOT NULL) AS "user",
            CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS decided_by,
            b.id AS bill_id, b.invoice_number, b.customer_name, b.status AS bill_status,
            business_date(b.created_at)::text AS opened, bt.payable_amount AS owed_now
     FROM staff_debt_recoveries r
     JOIN profiles u ON u.id = r.user_id
     JOIN bills b    ON b.id = r.bill_id
     JOIN bill_totals bt ON bt.bill_id = b.id
     LEFT JOIN profiles d ON d.id = r.decided_by
     WHERE r.status = ANY($1)
     ORDER BY r.created_at DESC
     LIMIT $2`,
    [statuses, limit],
  );
  return rows;
};

exports.countRecoveriesToConfirm = async () => {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM staff_debt_recoveries WHERE status = 'proposed'");
  return rows[0].n;
};

/** Move a recovery along: proposed → confirmed | cancelled; confirmed → deducted | cancelled. */
exports.decideRecovery = async ({ id, from, to, ownerId, note, payrollPeriod }) => {
  const { rows } = await pool.query(
    `UPDATE staff_debt_recoveries
     SET status = $3, decided_by = $4, decided_at = now(),
         note = COALESCE($5, note), payroll_period = COALESCE($6, payroll_period)
     WHERE id = $1 AND status = ANY($2)
     RETURNING id, user_id, bill_id, amount, status`,
    [id, from, to, ownerId, note ?? null, payrollPeriod ?? null],
  );
  return rows[0] || null;
};

/* ── Stage 6: debts, write-offs, reports ─────────────────────────────────── */

/** Every bill still owed (open or awaiting confirmation), with its owner. */
exports.listOwedBills = async () => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            business_date(b.created_at)::text AS business_date,
            bill_collection_base_due(b.created_at)::text AS base_due,
            b.collection_extended_until::text AS extended_until,
            bt.total, bt.amount_paid, bt.pending_amount, bt.balance_due, bt.payable_amount,
            b.owner_id, u.name AS owner_name, u.role AS owner_role, u.active AS owner_active,
            u.credit_limit, u.credit_limit_revoked_at IS NOT NULL AS owner_revoked,
            (SELECT r.status FROM staff_debt_recoveries r
              WHERE r.bill_id = b.id AND r.status IN ('proposed', 'confirmed', 'deducted')
              LIMIT 1) AS recovery_status,
            (SELECT json_build_object('responsible_name', a.responsible_name, 'due_date', a.due_date::text)
               FROM bill_collection_assignments a
              WHERE a.bill_id = b.id AND a.released_at IS NULL) AS management
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     LEFT JOIN profiles u ON u.id = b.owner_id
     WHERE b.status IN ('open', 'awaiting_confirmation')
       AND bt.balance_due >= 1
     ORDER BY b.created_at`,
  );
  return rows;
};

/** Dr 7209 / Cr 1201 and status written_off (see write_off_bad_debt). */
exports.writeOffBill = async ({ billId, by, reason }) => {
  const { rows } = await pool.query("SELECT write_off_bad_debt($1, $2, $3) AS r", [billId, by, reason]);
  return rows[0].r;
};

exports.listWriteOffs = async ({ from, to, limit }) => {
  const { rows } = await pool.query(
    `SELECT w.id, w.amount, w.reason, w.created_at, w.journal_entry_id,
            business_date(w.created_at)::text AS business_date,
            b.id AS bill_id, b.invoice_number, b.customer_name,
            business_date(b.created_at)::text AS opened,
            CASE WHEN o.id IS NULL THEN NULL
                 ELSE json_build_object('id', o.id, 'name', o.name, 'role', o.role, 'active', o.active) END AS owner,
            json_build_object('id', a.id, 'name', a.name) AS written_off_by
     FROM bad_debt_write_offs w
     JOIN bills b ON b.id = w.bill_id
     LEFT JOIN profiles o ON o.id = w.owner_id
     JOIN profiles a ON a.id = w.written_off_by
     WHERE business_date(w.created_at) BETWEEN $1::date AND $2::date
     ORDER BY w.created_at DESC
     LIMIT $3`,
    [from, to, limit],
  );
  return rows;
};

/**
 * Promises (approved plans and extensions) falling due between from and to,
 * one per bill and promised date (a bill is re-planned at every checkpoint
 * while it stays open), with how and when the bill was settled.
 */
exports.listPromises = async ({ from, to }) => {
  const { rows } = await pool.query(
    `WITH promises AS (
       SELECT DISTINCT ON (p.bill_id, p.promised_date)
              p.bill_id, p.owner_id, p.kind, p.promised_date, p.outstanding, p.created_at
       FROM collection_plans p
       WHERE p.status IN ('auto_approved', 'approved')
         AND p.kind IN ('plan', 'extension')
         AND p.promised_date BETWEEN $1::date AND $2::date
       ORDER BY p.bill_id, p.promised_date, p.created_at
     )
     SELECT pr.bill_id, pr.owner_id, pr.kind, pr.promised_date::text AS promised_date, pr.outstanding,
            business_date(pr.created_at)::text AS promised_on,
            u.name AS owner_name, u.role AS owner_role, u.active AS owner_active,
            b.invoice_number, b.customer_name, b.status AS bill_status, bt.balance_due,
            (SELECT max(business_date(pay.created_at)) FROM payments pay
              WHERE pay.bill_id = b.id AND pay.status = 'confirmed')::text AS last_paid_on
     FROM promises pr
     JOIN bills b        ON b.id = pr.bill_id
     JOIN bill_totals bt ON bt.bill_id = b.id
     JOIN profiles u     ON u.id = pr.owner_id
     ORDER BY pr.promised_date, u.name`,
    [from, to],
  );
  return rows;
};

/** Each day's checkpoints: who submitted what, when, and who decided. */
exports.listCheckpointLog = async ({ from, to, limit }) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.business_date::text AS business_date, c.status, c.total_outstanding, c.credit_limit,
            c.over_limit, c.has_extension, c.has_lapsed, c.mode, c.submitted_at, c.decided_at, c.decision_note,
            json_build_object('id', u.id, 'name', u.name, 'role', u.role) AS "user",
            CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS decided_by,
            (SELECT count(*)::int FROM collection_plans p WHERE p.checkpoint_id = c.id) AS plans,
            (SELECT count(*)::int FROM collection_plans p WHERE p.checkpoint_id = c.id AND p.kind = 'extension') AS extensions,
            (SELECT count(*)::int FROM collection_plans p WHERE p.checkpoint_id = c.id AND p.kind = 'lapsed') AS lapsed
     FROM collection_checkpoints c
     JOIN profiles u ON u.id = c.user_id
     LEFT JOIN profiles d ON d.id = c.decided_by
     WHERE c.business_date BETWEEN $1::date AND $2::date
     ORDER BY c.business_date DESC, c.submitted_at DESC
     LIMIT $3`,
    [from, to, limit],
  );
  return rows;
};
