const pool = require("../../config/db");

/**
 * Owner of the bill (the waiter holding the table, who carries its debt),
 * who entered it, and any ownership transfer waiting for acceptance.
 * Sub-selects, so they work in grouped and plain queries alike.
 */
/** A bill changes owner at most this many times (accepted or approved transfers). */
const MAX_BILL_TRANSFERS = 3;
/** A bill can be voided only this long after it was opened. */
const VOID_WINDOW_HOURS = 24;
exports.MAX_BILL_TRANSFERS = MAX_BILL_TRANSFERS;
exports.VOID_WINDOW_HOURS = VOID_WINDOW_HOURS;

const TRANSFER_COUNT_SQL = `(SELECT count(*)::int FROM bill_owner_transfers tc
          WHERE tc.bill_id = b.id AND tc.status IN ('accepted', 'approved'))`;

const OWNER_SQL = `
        b.owner_id,
        (SELECT json_build_object('id', ow.id, 'name', ow.name) FROM profiles ow WHERE ow.id = b.owner_id) AS owner_user,
        (SELECT json_build_object(
                  'id', t.id,
                  'to_user', json_build_object('id', tu.id, 'name', tu.name),
                  'requested_by', json_build_object('id', rq.id, 'name', rq.name),
                  'note', t.note,
                  'created_at', t.created_at)
           FROM bill_owner_transfers t
           JOIN profiles tu ON tu.id = t.to_owner
           JOIN profiles rq ON rq.id = t.requested_by
          WHERE t.bill_id = b.id AND t.status = 'pending'
          LIMIT 1) AS pending_transfer,
        ${TRANSFER_COUNT_SQL} AS transfer_count,
        (b.created_at < now() - interval '${VOID_WINDOW_HOURS} hours') AS void_expired`;

const CREATED_BY_SQL = `
        (SELECT json_build_object('id', cu.id, 'name', cu.name) FROM profiles cu WHERE cu.id = b.created_by) AS created_by_user`;

/* ---------- Bills ---------- */

exports.createBill = async (payload) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const columns = Object.keys(payload);
    const values = Object.values(payload);
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

    const insertSql = `
      INSERT INTO bills (${columns.join(", ")})
      VALUES (${placeholders})
      RETURNING id
    `;
    const { rows: inserted } = await client.query(insertSql, values);
    const billId = inserted[0].id;

    await client.query("COMMIT");

    // Fetch the newly created bill with nested data
    const selectSql = `
      SELECT
        b.id, b.invoice_number, b.customer_name, b.status, b.created_at, b.updated_at, b.created_by,
        ${OWNER_SQL},
        ${CREATED_BY_SQL},
        COALESCE(
          json_agg(
            json_build_object(
              'id', r.id,
              'round_number', r.round_number,
              'round_items', (
                SELECT COALESCE(json_agg(json_build_object(
                  'id', ri.id,
                  'quantity', ri.quantity,
                  'price', ri.price,
                  'product', json_build_object('id', p.id, 'name', p.name)
                )), '[]'::json)
                FROM round_items ri
                JOIN products p ON p.id = ri.product_id
                WHERE ri.round_id = r.id
              )
            )
          ) FILTER (WHERE r.id IS NOT NULL),
          '[]'::json
        ) AS rounds
      FROM bills b
      LEFT JOIN customers c ON c.id = b.customer_id
      LEFT JOIN rounds r ON r.bill_id = b.id
      WHERE b.id = $1
      GROUP BY b.id, c.id
    `;
    const { rows } = await client.query(selectSql, [billId]);
    const bill = rows[0] || null;
    if (bill && !bill.rounds) bill.rounds = [];
    return { data: bill, error: null };
  } catch (error) {
    await client.query("ROLLBACK");
    return { data: null, error };
  } finally {
    client.release();
  }
};

exports.findBillById = async (id) => {
  try {
    const sql = `
      SELECT
        b.*,
        ${OWNER_SQL},
        ${CREATED_BY_SQL},
        CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name) ELSE NULL END AS customer_account,
        COALESCE(
          json_agg(
            json_build_object(
              'id', r.id,
              'round_number', r.round_number,
              'bill_id', r.bill_id,
              'created_at', r.created_at,
              'round_items', (
                SELECT COALESCE(json_agg(json_build_object(
                  'id', ri.id,
                  'quantity', ri.quantity,
                  'price', ri.price,
                  'round_id', ri.round_id,
                  'product_id', ri.product_id,
                  'is_return', ri.is_return,
                  'is_exchanged', ri.is_exchanged,
                  'inventory_posted', ri.inventory_posted,
                  'created_at', r.created_at,
                  'product', json_build_object(
                    'id', p.id, 'name', p.name,
                    'price', p.price, 'cost_price', p.cost_price
                  )
                )), '[]'::json)
                FROM round_items ri
                JOIN products p ON p.id = ri.product_id
                WHERE ri.round_id = r.id
              )
            )
          ) FILTER (WHERE r.id IS NOT NULL),
          '[]'::json
        ) AS rounds
      FROM bills b
      LEFT JOIN customers c ON c.id = b.customer_id
      LEFT JOIN rounds r ON r.bill_id = b.id
      WHERE b.id = $1
      GROUP BY b.id, c.id
    `;
    const { rows } = await pool.query(sql, [id]);
    return { data: rows[0] || null, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

const ACTIVE_STATUSES = ["open", "awaiting_confirmation"];

exports.listBills = async (filters = {}) => {
  try {
    const conditions = [];
    const params = [];
    let statuses = null;

    if (filters.active === "true" || filters.active === true) {
      statuses = ACTIVE_STATUSES;
    } else if (filters.status) {
      statuses = filters.status.split(",").map((s) => s.trim());
    }
    if (statuses) {
      params.push(statuses);
      conditions.push(`b.status = ANY($${params.length}::text[])`);
    }

    // Active bills (open / awaiting confirmation) come back whole unless a
    // limit is asked for: a page of 50 hid older bills from the POS lists.
    const onlyActive = statuses && statuses.every((s) => ACTIVE_STATUSES.includes(s));
    const page = Math.max(1, parseInt(filters.page) || 1);
    const limit =
      !filters.limit && onlyActive ? null : Math.min(1000, Math.max(1, parseInt(filters.limit) || 50));
    const offset = limit ? (page - 1) * limit : 0;

    if (filters.startDate) {
      params.push(filters.startDate);
      conditions.push(`b.created_at >= $${params.length}`);
    }

    if (filters.endDate) {
      params.push(filters.endDate + "T23:59:59");
      conditions.push(`b.created_at <= $${params.length}`);
    }

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    // Count query
    const countSql = `SELECT COUNT(*) AS total FROM bills b ${whereClause}`;
    const { rows: countRows } = await pool.query(countSql, params);
    const count = parseInt(countRows[0].total, 10);

    // Data query
    params.push(limit);
    const limitParam = params.length;
    params.push(offset);
    const offsetParam = params.length;

    const sql = `
      SELECT
        b.id, b.invoice_number, b.customer_name, b.customer_id, b.status, b.created_at, b.updated_at,
        CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name) ELSE NULL END AS customer_account,
        json_build_object('id', cu.id, 'name', cu.name) AS created_by_user,
        json_build_object('id', uu.id, 'name', uu.name) AS updated_by_user,
        ${OWNER_SQL},
        (
          SELECT COALESCE(json_agg(json_build_object(
            'id', r.id,
            'round_number', r.round_number,
            'created_at', r.created_at,
            'round_items', (
              SELECT COALESCE(json_agg(json_build_object(
                'id', ri.id,
                'quantity', ri.quantity,
                'price', ri.price,
                'is_return', ri.is_return,
                'is_exchanged', ri.is_exchanged,
                'inventory_posted', ri.inventory_posted,
                'product', json_build_object('id', p.id, 'name', p.name, 'cost_price', p.cost_price)
              )), '[]'::json)
              FROM round_items ri
              JOIN products p ON p.id = ri.product_id
              WHERE ri.round_id = r.id
            )
          )), '[]'::json)
          FROM rounds r WHERE r.bill_id = b.id
        ) AS rounds,
        (
          SELECT COALESCE(json_agg(json_build_object(
            'id', pay.id,
            'amount', pay.amount,
            'payment_type', pay.payment_type,
            'status', pay.status,
            'is_paid', pay.is_paid,
            'created_at', pay.created_at
          )), '[]'::json)
          FROM payments pay WHERE pay.bill_id = b.id
        ) AS payments
      FROM bills b
      LEFT JOIN profiles cu ON cu.id = b.created_by
      LEFT JOIN profiles uu ON uu.id = b.updated_by
      LEFT JOIN customers c ON c.id = b.customer_id
      ${whereClause}
      ORDER BY b.created_at DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `;

    const { rows: data } = await pool.query(sql, params);

    return {
      data,
      error: null,
      count,
      pagination: {
        page,
        limit: limit ?? count,
        total: count,
        totalPages: limit ? Math.ceil(count / limit) : 1,
      },
    };
  } catch (error) {
    return { data: null, error, count: 0, pagination: {} };
  }
};

exports.updateBillStatus = async (id, status, userId) => {
  try {
    const sql = `
      UPDATE bills
      SET status = $1, updated_by = $2
      WHERE id = $3
      RETURNING *
    `;
    const { rows } = await pool.query(sql, [status, userId, id]);
    return { data: rows[0] || null, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

/* ---------- Rounds ---------- */

exports.createRound = async (payload) => {
  try {
    const columns = Object.keys(payload);
    const values = Object.values(payload);
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

    const sql = `
      INSERT INTO rounds (${columns.join(", ")})
      VALUES (${placeholders})
      RETURNING *
    `;
    const { rows } = await pool.query(sql, values);
    return { data: rows[0] || null, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.insertRoundItems = async (items) => {
  try {
    if (!items || items.length === 0) return { data: [], error: null };

    const columns = Object.keys(items[0]);
    const placeholders = items
      .map(
        (_, rowIdx) =>
          `(${columns.map((_, colIdx) => `$${rowIdx * columns.length + colIdx + 1}`).join(", ")})`,
      )
      .join(", ");
    const values = items.flatMap((item) => columns.map((col) => item[col]));

    const sql = `
      INSERT INTO round_items (${columns.join(", ")})
      VALUES ${placeholders}
    `;
    await pool.query(sql, values);
    return { data: null, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

/* ---------- Stats ---------- */

/**
 * Every bill still open (open / awaiting confirmation), with its totals, the
 * EAT calendar day it was opened, and its latest M-Pesa prompt. The service
 * splits them into carried forward / in range / after range.
 */
exports.listOpenBillsWithTotals = async () => {
  const { rows } = await pool.query(
    `SELECT b.id, b.invoice_number, b.customer_name, b.status, b.created_at,
            to_char(b.created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS bill_date,
            bt.created_by_name, ow.name AS owner_name, bt.total, bt.amount_paid, bt.pending_amount,
            bt.balance_due, bt.payable_amount,
            stk.status AS stk_status, stk.created_at AS stk_at,
            ${OWNER_SQL}
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     LEFT JOIN profiles ow ON ow.id = b.owner_id
     LEFT JOIN LATERAL (
        SELECT r.status, r.created_at
        FROM mpesa_stk_requests r
        WHERE r.bill_id = b.id
           OR r.batch_id IN (SELECT bb.batch_id FROM mpesa_stk_batch_bills bb WHERE bb.bill_id = b.id)
        ORDER BY r.created_at DESC
        LIMIT 1
     ) stk ON true
     WHERE b.status IN ('open', 'awaiting_confirmation')
     ORDER BY b.created_at DESC`,
  );
  return rows;
};

exports.listBillsByUser = async (userId, startDate, endDate) => {
  try {
    const sql = `
      SELECT
        b.id, b.invoice_number, b.status, b.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'id', r.id,
              'round_items', (
                SELECT COALESCE(json_agg(json_build_object(
                  'quantity', ri.quantity,
                  'price', ri.price
                )), '[]'::json)
                FROM round_items ri
                WHERE ri.round_id = r.id
              )
            )
          ) FILTER (WHERE r.id IS NOT NULL),
          '[]'::json
        ) AS rounds
      FROM bills b
      LEFT JOIN rounds r ON r.bill_id = b.id
      WHERE b.created_by = $1
        AND b.created_at >= $2
        AND b.created_at <= $3
      GROUP BY b.id
      ORDER BY b.created_at DESC
    `;
    const { rows } = await pool.query(sql, [userId, startDate, endDate]);
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.listBillsByDateRange = async (startDate, endDate) => {
  try {
    const sql = `
      SELECT
        b.id, b.invoice_number, b.status, b.created_at,
        COALESCE(
          json_agg(
            json_build_object(
              'id', r.id,
              'round_items', (
                SELECT COALESCE(json_agg(json_build_object(
                  'quantity', ri.quantity,
                  'price', ri.price
                )), '[]'::json)
                FROM round_items ri
                WHERE ri.round_id = r.id
              )
            )
          ) FILTER (WHERE r.id IS NOT NULL),
          '[]'::json
        ) AS rounds
      FROM bills b
      LEFT JOIN rounds r ON r.bill_id = b.id
      WHERE b.created_at >= $1
        AND b.created_at <= $2
      GROUP BY b.id
      ORDER BY b.created_at DESC
    `;
    const { rows } = await pool.query(sql, [startDate, endDate]);
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

/* ---------- Sale Posting RPCs ---------- */

/** Removes a round whose items or sale could not be saved (items cascade). */
exports.deleteRound = async (roundId) => {
  try {
    await pool.query("DELETE FROM rounds WHERE id = $1", [roundId]);
    return { error: null };
  } catch (error) {
    return { error };
  }
};

exports.postRoundSale = async (roundId) => {
  try {
    const { rows } = await pool.query("SELECT * FROM post_round_sale($1)", [
      roundId,
    ]);
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.reverseBillSale = async (billId) => {
  try {
    const { rows } = await pool.query("SELECT * FROM reverse_bill_sale($1)", [
      billId,
    ]);
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.findRoundItemById = async (roundItemId) => {
  try {
    const sql = `
      SELECT
        ri.id, ri.product_id, ri.quantity, ri.price,
        ri.inventory_posted, ri.is_exchanged,
        json_build_object(
          'id', r.id,
          'bill_id', r.bill_id,
          'created_at', r.created_at
        ) AS round
      FROM round_items ri
      JOIN rounds r ON r.id = ri.round_id
      WHERE ri.id = $1
    `;
    const { rows } = await pool.query(sql, [roundItemId]);
    return { data: rows[0] || null, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.reverseRoundItem = async (roundItemId, returnedQuantity) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM reverse_round_item($1, $2)",
      [roundItemId, returnedQuantity],
    );
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

exports.getNextRoundNumber = async (billId) => {
  try {
    const sql = `
      SELECT round_number
      FROM rounds
      WHERE bill_id = $1
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const { rows } = await pool.query(sql, [billId]);
    return rows.length ? rows[0].round_number + 1 : 1;
  } catch (error) {
    return 1;
  }
};

/* ---------- Ownership ---------- */

/** Staff a bill can belong to: active users whose role has POS access. */
exports.listBillOwners = async () => {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.role
     FROM profiles p
     JOIN system_roles sr ON sr.code = p.role
     WHERE p.active AND sr.active AND sr.permissions @> '["pos_access"]'::jsonb
     ORDER BY p.name`,
  );
  return rows;
};

/** An active user who may own bills (POS access), or null. */
exports.findBillOwner = async (userId) => {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.role
     FROM profiles p
     JOIN system_roles sr ON sr.code = p.role
     WHERE p.id = $1 AND p.active AND sr.active AND sr.permissions @> '["pos_access"]'::jsonb`,
    [userId],
  );
  return rows[0] || null;
};

/** The bill's current owner and status. */
exports.getBillOwnership = async (billId) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.owner_id, b.status, b.customer_name, b.invoice_number, b.created_at,
            ${TRANSFER_COUNT_SQL} AS transfer_count,
            (b.created_at < now() - interval '${VOID_WINDOW_HOURS} hours') AS void_expired
     FROM bills b WHERE b.id = $1`,
    [billId],
  );
  return rows[0] || null;
};

/** Create a transfer request, replacing any pending one for the bill. */
exports.createOwnerTransfer = async ({ billId, fromOwner, toOwner, requestedBy, note }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE bill_owner_transfers
       SET status = 'cancelled', decided_by = $2, decided_at = now(), decision_note = 'replaced by a new request'
       WHERE bill_id = $1 AND status = 'pending'`,
      [billId, requestedBy],
    );
    const { rows } = await client.query(
      `INSERT INTO bill_owner_transfers (bill_id, from_owner, to_owner, requested_by, note)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [billId, fromOwner, toOwner, requestedBy, note],
    );
    await client.query("COMMIT");
    return rows[0];
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

/** Bump updated_at so the bills trigger tells every till (pending transfer shown / gone). */
exports.touchBill = async (billId) => {
  await pool.query("UPDATE bills SET updated_at = now() WHERE id = $1", [billId]);
};

exports.getOwnerTransfer = async (id) => {
  const { rows } = await pool.query("SELECT * FROM bill_owner_transfers WHERE id = $1", [id]);
  return rows[0] || null;
};

/** accepted | approved | rejected | cancelled (first decision wins; see decide_bill_owner_transfer). */
exports.decideOwnerTransfer = async ({ transferId, decision, decidedBy, note }) => {
  const { rows } = await pool.query(
    "SELECT decide_bill_owner_transfer($1, $2, $3, $4) AS result",
    [transferId, decision, decidedBy, note ?? null],
  );
  return rows[0].result;
};

/** Transfers for the ERP (Owners): pending ones on bills still open, or recent history. */
exports.listOwnerTransfers = async ({ status, limit }) => {
  const params = [];
  const where = [];
  if (status === "pending") {
    where.push("t.status = 'pending'", "b.status IN ('open', 'awaiting_confirmation')");
  } else if (status) {
    params.push(status);
    where.push(`t.status = $${params.length}`);
  }
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT t.id, t.bill_id, t.status, t.note, t.created_at, t.decided_at, t.decision_note,
            b.invoice_number, b.customer_name, b.status AS bill_status,
            bt.total, bt.balance_due,
            json_build_object('id', fo.id, 'name', fo.name) AS from_user,
            json_build_object('id', tu.id, 'name', tu.name) AS to_user,
            json_build_object('id', rq.id, 'name', rq.name) AS requested_by,
            CASE WHEN dc.id IS NULL THEN NULL ELSE json_build_object('id', dc.id, 'name', dc.name) END AS decided_by
     FROM bill_owner_transfers t
     JOIN bills b         ON b.id = t.bill_id
     JOIN bill_totals bt  ON bt.bill_id = b.id
     JOIN profiles fo     ON fo.id = t.from_owner
     JOIN profiles tu     ON tu.id = t.to_owner
     JOIN profiles rq     ON rq.id = t.requested_by
     LEFT JOIN profiles dc ON dc.id = t.decided_by
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY t.created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows;
};

/** Names of profiles by id (for notifications). */
exports.getProfileNames = async (ids) => {
  const { rows } = await pool.query("SELECT id, name FROM profiles WHERE id = ANY($1::uuid[])", [ids]);
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
};
