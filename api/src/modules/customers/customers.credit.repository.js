/**
 * Customer credit: names and aliases, and the bill facts the credit score is
 * worked out from. A customer's bills are those linked to the profile, plus
 * unlinked bills typed with the profile's name or one of its aliases (most
 * bills are a typed name only).
 */
const pool = require("../../config/db");

const key = (name) => String(name || "").trim().toLowerCase();
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Every name a customer goes by, lower-cased: its own name and its aliases. */
const NAME_KEYS = `
  SELECT c.id AS customer_id, lower(btrim(c.name)) AS name_key FROM customers c
  UNION
  SELECT a.customer_id, a.alias_key FROM customer_aliases a`;

/** The one profile a typed name belongs to, or null (unknown or ambiguous). */
exports.resolveName = async (name) => {
  const k = key(name);
  if (!k) return null;
  const { rows } = await pool.query(
    `SELECT DISTINCT n.customer_id FROM (${NAME_KEYS}) n WHERE n.name_key = $1`,
    [k],
  );
  return rows.length === 1 ? rows[0].customer_id : null;
};

/** Profiles whose name or alias starts with (or has a word starting with) q. */
exports.searchProfiles = async (q, limit = 8) => {
  const k = likeEscape(key(q));
  if (!k) return [];
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.phone, c.credit_limit, c.director_profile_id,
            d.name AS director_name, a.alias AS matched_alias
     FROM customers c
     LEFT JOIN profiles d ON d.id = c.director_profile_id
     LEFT JOIN LATERAL (
       SELECT alias FROM customer_aliases
       WHERE customer_id = c.id AND alias_key LIKE $1 || '%'
       ORDER BY length(alias) LIMIT 1
     ) a ON true
     WHERE lower(c.name) LIKE $1 || '%' OR lower(c.name) LIKE '% ' || $1 || '%' OR a.alias IS NOT NULL
     ORDER BY (lower(btrim(c.name)) = $2 OR a.alias IS NOT NULL AND lower(a.alias) = $2) DESC, c.name
     LIMIT $3`,
    [k, key(q), limit],
  );
  return rows;
};

exports.findProfile = async (id) => {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.phone, c.credit_limit, c.director_profile_id, d.name AS director_name
     FROM customers c LEFT JOIN profiles d ON d.id = c.director_profile_id
     WHERE c.id = $1`,
    [id],
  );
  return rows[0] || null;
};

/**
 * Bill facts per customer (all customers when ids is null):
 *  - outstanding / open_bills / oldest_open_days: open bills with a balance
 *  - written_off_amount / written_off_bills
 *  - avg_days / scored_bills: days from the bill's business day to the day it
 *    was settled, for bills settled in the last 12 months, plus open bills at
 *    their age today. Settled = last confirmed payment, else the last payment
 *    in the audit log; a bill with neither is left out (bills.updated_at is
 *    not used: a data migration rewrote it for most bills).
 */
exports.getFacts = async (ids = null) => {
  const { rows } = await pool.query(
    `WITH keys AS (${NAME_KEYS}),
     cust AS (SELECT id FROM customers WHERE $1::uuid[] IS NULL OR id = ANY($1::uuid[])),
     cust_bills AS (
       SELECT b.id, c.id AS customer_id
       FROM cust c JOIN bills b ON b.customer_id = c.id
       UNION
       SELECT b.id, k.customer_id
       FROM cust c JOIN keys k ON k.customer_id = c.id
       JOIN bills b ON b.customer_id IS NULL AND lower(btrim(b.customer_name)) = k.name_key
     ),
     days AS (
       SELECT cb.customer_id, b.status, bt.total, bt.amount_paid, bt.balance_due,
              business_date(b.created_at) AS opened,
              CASE
                WHEN b.status = 'completed' THEN GREATEST(0, COALESCE(
                  (SELECT business_date(max(p.created_at)) FROM payments p
                   WHERE p.bill_id = b.id AND p.status = 'confirmed'),
                  (SELECT business_date(max(al.created_at)) FROM audit_logs al
                   WHERE al.entity = 'payments' AND al.entity_id = b.id::text
                     AND al.action = 'PAYMENT_PROCESSED')) - business_date(b.created_at))
                WHEN b.status IN ('open', 'awaiting_confirmation') AND bt.balance_due > 0
                  THEN business_date(now()) - business_date(b.created_at)
              END AS days
       FROM cust_bills cb JOIN bills b ON b.id = cb.id JOIN bill_totals bt ON bt.bill_id = b.id
       WHERE b.status <> 'void'
     )
     SELECT c.id AS customer_id,
            COALESCE(SUM(d.balance_due) FILTER (WHERE d.status IN ('open', 'awaiting_confirmation')), 0) AS outstanding,
            COUNT(*) FILTER (WHERE d.status IN ('open', 'awaiting_confirmation') AND d.balance_due > 0)::int AS open_bills,
            MAX(d.days) FILTER (WHERE d.status IN ('open', 'awaiting_confirmation') AND d.balance_due > 0) AS oldest_open_days,
            COALESCE(SUM(d.total - d.amount_paid) FILTER (WHERE d.status = 'written_off'), 0) AS written_off_amount,
            COUNT(*) FILTER (WHERE d.status = 'written_off')::int AS written_off_bills,
            round(AVG(d.days) FILTER (WHERE d.days IS NOT NULL
              AND (d.status <> 'completed' OR d.opened >= business_date(now()) - 365)), 1) AS avg_days,
            COUNT(*) FILTER (WHERE d.days IS NOT NULL
              AND (d.status <> 'completed' OR d.opened >= business_date(now()) - 365))::int AS scored_bills
     FROM cust c LEFT JOIN days d ON d.customer_id = c.id
     GROUP BY c.id`,
    [ids],
  );
  return rows;
};

exports.getBandSettings = async () => {
  const { rows } = await pool.query(
    `SELECT key, value FROM settings WHERE key IN ('credit_score_green_max_days', 'credit_score_amber_max_days')`,
  );
  const m = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
  return {
    greenMaxDays: Number.isFinite(m.credit_score_green_max_days) ? m.credit_score_green_max_days : 7,
    amberMaxDays: Number.isFinite(m.credit_score_amber_max_days) ? m.credit_score_amber_max_days : 30,
  };
};

// ── Aliases ─────────────────────────────────────────────────────────────────

exports.listAliases = async (customerId) => {
  const { rows } = await pool.query(
    `SELECT id, alias, created_at FROM customer_aliases WHERE customer_id = $1 ORDER BY alias`,
    [customerId],
  );
  return rows;
};

/**
 * Adds an alias. Returns { alias } when saved, null for an empty name, or the
 * reason it wasn't: { clash } (another profile's name or alias),
 * { ownName } (this profile's own name) or { exists } (already its alias).
 */
exports.addAlias = async (customerId, alias) => {
  const name = String(alias || "").trim();
  if (!name) return null;
  const k = key(name);
  const clash = await pool.query(
    `SELECT c.id, c.name FROM customers c
     WHERE lower(btrim(c.name)) = $1 AND c.id <> $2
     UNION
     SELECT c.id, c.name FROM customer_aliases a JOIN customers c ON c.id = a.customer_id
     WHERE a.alias_key = $1 AND a.customer_id <> $2`,
    [k, customerId],
  );
  if (clash.rows.length) return { clash: clash.rows[0] };
  const own = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1 AND lower(btrim(name)) = $2) AS own_name,
            EXISTS (SELECT 1 FROM customer_aliases WHERE customer_id = $1 AND alias_key = $2) AS exists`,
    [customerId, k],
  );
  if (own.rows[0].own_name) return { ownName: true };
  if (own.rows[0].exists) return { exists: true };
  const { rows } = await pool.query(
    `INSERT INTO customer_aliases (customer_id, alias) VALUES ($1, $2)
     RETURNING id, alias, created_at`,
    [customerId, name],
  );
  return { alias: rows[0] };
};

exports.removeAlias = async (customerId, aliasId) => {
  const { rowCount } = await pool.query(
    `DELETE FROM customer_aliases WHERE id = $1 AND customer_id = $2`,
    [aliasId, customerId],
  );
  return rowCount > 0;
};

/** Credit limit and director link (owners only; checked by the caller). */
exports.updateCreditSettings = async (customerId, { creditLimit, directorProfileId }) => {
  const sets = [];
  const params = [customerId];
  if (creditLimit !== undefined) {
    params.push(creditLimit);
    sets.push(`credit_limit = $${params.length}`);
  }
  if (directorProfileId !== undefined) {
    params.push(directorProfileId);
    sets.push(`director_profile_id = $${params.length}`);
  }
  if (!sets.length) return null;
  const { rows } = await pool.query(
    `UPDATE customers SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING id`,
    params,
  );
  return rows[0] || null;
};

exports.findStaff = async (profileId) => {
  const { rows } = await pool.query(`SELECT id, name, role FROM profiles WHERE id = $1`, [profileId]);
  return rows[0] || null;
};
