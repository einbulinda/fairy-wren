/**
 * Management collection checkpoint (migration 20261210_002): bills whose
 * collection management has taken over from the staff member who owns them.
 * Dates are returned as 'YYYY-MM-DD' text (see collections.repository).
 */
const pool = require("../../config/db");

/** The bill's active assignment as JSON, or NULL. `b` is the bills alias. */
const ASSIGNMENT_JSON = `
  (SELECT json_build_object(
            'id', a.id, 'responsible_profile_id', a.responsible_profile_id,
            'responsible_name', a.responsible_name, 'customer_contact', a.customer_contact,
            'remarks', a.remarks, 'due_date', a.due_date::text,
            'created_at', a.created_at, 'created_by', json_build_object('id', cb.id, 'name', cb.name),
            'updated_at', a.updated_at,
            'updated_by', CASE WHEN ub.id IS NULL THEN NULL ELSE json_build_object('id', ub.id, 'name', ub.name) END)
     FROM bill_collection_assignments a
     JOIN profiles cb      ON cb.id = a.created_by
     LEFT JOIN profiles ub ON ub.id = a.updated_by
    WHERE a.bill_id = b.id AND a.released_at IS NULL)`;

const BILL_SQL = `
  SELECT b.id, b.invoice_number, b.customer_name, b.customer_id, b.status, b.created_at,
         business_date(b.created_at)::text AS business_date,
         bill_collection_base_due(b.created_at)::text AS base_due,
         b.collection_extended_until::text AS extended_until,
         bt.total, bt.amount_paid, bt.pending_amount, bt.balance_due, bt.payable_amount,
         b.owner_id, u.name AS owner_name, u.role AS owner_role, u.active AS owner_active,
         (SELECT json_build_object('kind', p.kind, 'reason', p.reason, 'promised_date', p.promised_date::text,
                                   'status', p.status, 'at', p.created_at)
            FROM collection_plans p WHERE p.bill_id = b.id
           ORDER BY p.created_at DESC LIMIT 1) AS last_plan,
         ${ASSIGNMENT_JSON} AS assignment,
         prof.id AS profile_id, prof.name AS profile_name
  FROM bills b
  JOIN bill_totals bt   ON bt.bill_id = b.id
  LEFT JOIN profiles u  ON u.id = b.owner_id
  -- The customer profile: linked, or the one profile the typed name or alias belongs to.
  LEFT JOIN customers prof ON prof.id = COALESCE(b.customer_id, (
    SELECT min(n.customer_id::text)::uuid FROM (
      SELECT c.id AS customer_id FROM customers c WHERE lower(btrim(c.name)) = lower(btrim(b.customer_name))
      UNION
      SELECT a.customer_id FROM customer_aliases a WHERE a.alias_key = lower(btrim(b.customer_name))
    ) n HAVING count(*) = 1))`;

/** Every bill still owed (open or awaiting confirmation, at least KSh 1). */
exports.listOwedBills = async () => {
  const { rows } = await pool.query(
    `${BILL_SQL}
     WHERE b.status IN ('open', 'awaiting_confirmation') AND bt.payable_amount >= 1
     ORDER BY b.created_at`,
  );
  return rows;
};

exports.getBill = async (billId) => {
  const { rows } = await pool.query(`${BILL_SQL} WHERE b.id = $1`, [billId]);
  return rows[0] || null;
};

/** Active staff, for the "responsible party" list. */
exports.listStaff = async () => {
  const { rows } = await pool.query(
    `SELECT id, name, role FROM profiles WHERE active IS TRUE ORDER BY lower(name)`,
  );
  return rows;
};

exports.getProfile = async (id) => {
  const { rows } = await pool.query("SELECT id, name, active FROM profiles WHERE id = $1", [id]);
  return rows[0] || null;
};

/** Insert, or update the bill's active assignment. Returns { id, created }. */
exports.saveAssignment = async (a) => {
  const { rows } = await pool.query(
    `INSERT INTO bill_collection_assignments
       (bill_id, responsible_profile_id, responsible_name, customer_contact, remarks, due_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (bill_id) WHERE released_at IS NULL DO UPDATE SET
       responsible_profile_id = EXCLUDED.responsible_profile_id,
       responsible_name = EXCLUDED.responsible_name,
       customer_contact = EXCLUDED.customer_contact,
       remarks = EXCLUDED.remarks,
       due_date = EXCLUDED.due_date,
       updated_by = EXCLUDED.created_by,
       updated_at = now()
     RETURNING id, (xmax = 0) AS created`,
    [a.billId, a.responsibleProfileId, a.responsibleName, a.customerContact, a.remarks, a.dueDate, a.by],
  );
  return rows[0];
};

/** Save the same details on several bills at once (all or nothing). */
exports.saveAssignments = async (list) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = [];
    for (const a of list) {
      const { rows } = await client.query(
        `INSERT INTO bill_collection_assignments
           (bill_id, responsible_profile_id, responsible_name, customer_contact, remarks, due_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (bill_id) WHERE released_at IS NULL DO UPDATE SET
           responsible_profile_id = EXCLUDED.responsible_profile_id,
           responsible_name = EXCLUDED.responsible_name,
           customer_contact = EXCLUDED.customer_contact,
           remarks = EXCLUDED.remarks,
           due_date = EXCLUDED.due_date,
           updated_by = EXCLUDED.created_by,
           updated_at = now()
         RETURNING id, bill_id, (xmax = 0) AS created`,
        [a.billId, a.responsibleProfileId, a.responsibleName, a.customerContact, a.remarks, a.dueDate, a.by],
      );
      out.push(rows[0]);
    }
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

exports.getBills = async (billIds) => {
  const { rows } = await pool.query(`${BILL_SQL} WHERE b.id = ANY($1::uuid[]) ORDER BY b.created_at`, [billIds]);
  return rows;
};

/** Hand the bill back to its owner's checkpoint. Returns the released id or null. */
exports.releaseAssignment = async ({ billId, by, note }) => {
  const { rows } = await pool.query(
    `UPDATE bill_collection_assignments
     SET released_at = now(), released_by = $2, release_note = $3
     WHERE bill_id = $1 AND released_at IS NULL
     RETURNING id`,
    [billId, by, note],
  );
  return rows[0]?.id || null;
};

/** Save the contact on the customer's profile when it has none yet. */
exports.fillCustomerPhone = async (customerId, phone) => {
  const { rowCount } = await pool.query(
    `UPDATE customers SET phone = $2, updated_at = now()
     WHERE id = $1 AND NULLIF(btrim(phone), '') IS NULL`,
    [customerId, phone],
  );
  return rowCount > 0;
};

/** How many of a user's open bills management has taken over. */
exports.countManagedForOwner = async (userId) => {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n, COALESCE(sum(bt.payable_amount), 0) AS owed
     FROM bills b
     JOIN bill_totals bt ON bt.bill_id = b.id
     JOIN bill_collection_assignments a ON a.bill_id = b.id AND a.released_at IS NULL
     WHERE b.owner_id = $1 AND b.status IN ('open', 'awaiting_confirmation')`,
    [userId],
  );
  return rows[0];
};
