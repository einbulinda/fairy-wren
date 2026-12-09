const pool = require("../../config/db");

/*
 * Executive dashboard queries. Every date is a business day
 * (business_date(): the bar's day runs from the configured start, 09:00, to
 * the next morning), so a Saturday night's sales stay on Saturday.
 * Sales are bills that were not voided; written-off bills are still sales
 * (their loss shows under leakage).
 */

const BD = (col) => `business_date(${col})`;

/** Today's business date. */
exports.getToday = async () => {
  const { rows } = await pool.query("SELECT business_date(now())::text AS today");
  return rows[0].today;
};

/** The month's target, if one was set. */
exports.getTarget = async (year, month) => {
  const { rows } = await pool.query(
    `SELECT target_revenue, target_gross_margin, auto_generated
     FROM business_targets WHERE year = $1 AND month = $2 LIMIT 1`,
    [year, month],
  );
  return rows[0] || null;
};

/** Bills and sales between two business days (inclusive). */
exports.getSales = async (from, to) => {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS bills, COALESCE(SUM(bt.total), 0) AS sales
     FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
     WHERE b.status <> 'void' AND ${BD("b.created_at")} BETWEEN $1::date AND $2::date`,
    [from, to],
  );
  return rows[0];
};

/**
 * Item sales and their cost (product cost price) between two business days,
 * for the gross margin. Returns lines count where the product has no cost.
 */
exports.getMargin = async (from, to) => {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(ri.quantity * ri.price * s.sign), 0)                       AS sales,
            COALESCE(SUM(ri.quantity * COALESCE(pr.cost_price, 0) * s.sign), 0)    AS cost,
            COUNT(*) FILTER (WHERE COALESCE(pr.cost_price, 0) = 0)::int             AS lines_without_cost
     FROM round_items ri
     JOIN rounds r    ON r.id = ri.round_id
     JOIN bills b     ON b.id = r.bill_id
     JOIN products pr ON pr.id = ri.product_id
     CROSS JOIN LATERAL (SELECT CASE WHEN COALESCE(ri.is_return, false) THEN -1 ELSE 1 END AS sign) s
     WHERE b.status <> 'void' AND ${BD("r.created_at")} BETWEEN $1::date AND $2::date`,
    [from, to],
  );
  return rows[0];
};

/** Money collected (confirmed payments) by type, and how much M-Pesa is matched to the till. */
exports.getCollections = async (from, to) => {
  const { rows } = await pool.query(
    `SELECT p.payment_type,
            COALESCE(SUM(p.amount), 0) AS amount,
            COUNT(*)::int AS count,
            COALESCE(SUM(p.amount) FILTER (WHERE EXISTS (
              SELECT 1 FROM mpesa_allocations al
              WHERE al.payment_id = p.id AND al.reversed_at IS NULL)), 0) AS matched
     FROM payments p
     WHERE p.status = 'confirmed' AND ${BD("p.created_at")} BETWEEN $1::date AND $2::date
     GROUP BY p.payment_type
     ORDER BY amount DESC`,
    [from, to],
  );
  return rows;
};

/** Everything owed to the business right now, aged, and who holds it. */
exports.getReceivables = async () => {
  const [buckets, holders] = await Promise.all([
    pool.query(
      `WITH owed AS (
         SELECT bt.balance_due AS owed, business_date(now()) - ${BD("b.created_at")} AS age
         FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
         WHERE b.status IN ('open', 'awaiting_confirmation') AND bt.balance_due > 0)
       SELECT COUNT(*)::int AS bills, COALESCE(SUM(owed), 0) AS total,
              COALESCE(SUM(owed) FILTER (WHERE age <= 7), 0)              AS d0_7,
              COUNT(*) FILTER (WHERE age <= 7)::int                       AS n0_7,
              COALESCE(SUM(owed) FILTER (WHERE age BETWEEN 8 AND 30), 0)  AS d8_30,
              COUNT(*) FILTER (WHERE age BETWEEN 8 AND 30)::int           AS n8_30,
              COALESCE(SUM(owed) FILTER (WHERE age BETWEEN 31 AND 60), 0) AS d31_60,
              COUNT(*) FILTER (WHERE age BETWEEN 31 AND 60)::int          AS n31_60,
              COALESCE(SUM(owed) FILTER (WHERE age > 60), 0)              AS d60,
              COUNT(*) FILTER (WHERE age > 60)::int                       AS n60
       FROM owed`,
    ),
    pool.query(
      `SELECT COALESCE(pf.name, '(no owner)') AS name, pf.active,
              COUNT(*)::int AS bills, SUM(bt.balance_due) AS owed,
              SUM(bt.balance_due) FILTER (WHERE business_date(now()) - ${BD("b.created_at")} > 30) AS over30,
              MAX(business_date(now()) - ${BD("b.created_at")})::int AS oldest_days
       FROM bills b
       JOIN bill_totals bt   ON bt.bill_id = b.id
       LEFT JOIN profiles pf ON pf.id = b.owner_id
       WHERE b.status IN ('open', 'awaiting_confirmation') AND bt.balance_due > 0
       GROUP BY pf.name, pf.active
       ORDER BY owed DESC
       LIMIT 6`,
    ),
  ]);
  return { ...buckets.rows[0], holders: holders.rows };
};

/** Voided bills (with items) and write-offs between two business days. */
exports.getLeakage = async (from, to) => {
  const [voids, voiders, writeOffs] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(bt.total), 0) AS value
       FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
       WHERE b.status = 'void' AND bt.total > 0 AND ${BD("b.created_at")} BETWEEN $1::date AND $2::date`,
      [from, to],
    ),
    pool.query(
      `SELECT COALESCE(pf.name, '?') AS name, COUNT(*)::int AS count, SUM(bt.total) AS value
       FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
       LEFT JOIN profiles pf ON pf.id = COALESCE(b.updated_by, b.created_by)
       WHERE b.status = 'void' AND bt.total > 0 AND ${BD("b.created_at")} BETWEEN $1::date AND $2::date
       GROUP BY pf.name ORDER BY value DESC LIMIT 3`,
      [from, to],
    ),
    pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0) AS value
       FROM bad_debt_write_offs WHERE ${BD("created_at")} BETWEEN $1::date AND $2::date`,
      [from, to],
    ),
  ]);
  return { voids: voids.rows[0], voiders: voiders.rows, writeOffs: writeOffs.rows[0] };
};

/** Monthly sales and gross margin for the 12 months ending with `to`'s month. */
exports.getTrend = async (to) => {
  const { rows } = await pool.query(
    `WITH months AS (
       SELECT generate_series(date_trunc('month', $1::date) - interval '11 months',
                              date_trunc('month', $1::date), interval '1 month')::date AS m),
     sales AS (
       SELECT date_trunc('month', ${BD("b.created_at")})::date AS m, SUM(bt.total) AS sales, COUNT(*)::int AS bills
       FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
       WHERE b.status <> 'void'
         AND ${BD("b.created_at")} BETWEEN (date_trunc('month', $1::date) - interval '11 months')::date AND $1::date
       GROUP BY 1),
     margin AS (
       SELECT date_trunc('month', ${BD("r.created_at")})::date AS m,
              SUM(ri.quantity * ri.price * CASE WHEN COALESCE(ri.is_return, false) THEN -1 ELSE 1 END) AS item_sales,
              SUM(ri.quantity * COALESCE(pr.cost_price, 0) * CASE WHEN COALESCE(ri.is_return, false) THEN -1 ELSE 1 END) AS cost
       FROM round_items ri JOIN rounds r ON r.id = ri.round_id
       JOIN bills b ON b.id = r.bill_id JOIN products pr ON pr.id = ri.product_id
       WHERE b.status <> 'void'
         AND ${BD("r.created_at")} BETWEEN (date_trunc('month', $1::date) - interval '11 months')::date AND $1::date
       GROUP BY 1)
     SELECT to_char(months.m, 'YYYY-MM') AS month,
            COALESCE(s.sales, 0) AS sales, COALESCE(s.bills, 0) AS bills,
            CASE WHEN mg.item_sales > 0 THEN round((1 - mg.cost / mg.item_sales) * 100, 1) END AS gross_margin
     FROM months
     LEFT JOIN sales s   ON s.m = months.m
     LEFT JOIN margin mg ON mg.m = months.m
     ORDER BY months.m`,
    [to],
  );
  return rows;
};

/** Average sales per weekday and share of sales per hour, over the 12 weeks ending `to`. */
exports.getRhythm = async (to) => {
  const [days, hours] = await Promise.all([
    pool.query(
      `WITH days AS (
         SELECT d::date AS day FROM generate_series($1::date - 83, $1::date, interval '1 day') d),
       daily AS (
         SELECT ${BD("b.created_at")} AS day, SUM(bt.total) AS sales
         FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
         WHERE b.status <> 'void' AND ${BD("b.created_at")} BETWEEN $1::date - 83 AND $1::date
         GROUP BY 1)
       SELECT extract(isodow FROM days.day)::int AS dow, round(AVG(COALESCE(daily.sales, 0))) AS avg_sales
       FROM days LEFT JOIN daily ON daily.day = days.day
       GROUP BY 1 ORDER BY 1`,
      [to],
    ),
    pool.query(
      `SELECT extract(hour FROM b.created_at AT TIME ZONE 'Africa/Nairobi')::int AS hour,
              SUM(bt.total) AS sales, COUNT(*)::int AS bills
       FROM bills b JOIN bill_totals bt ON bt.bill_id = b.id
       WHERE b.status <> 'void' AND ${BD("b.created_at")} BETWEEN $1::date - 83 AND $1::date
       GROUP BY 1 ORDER BY 1`,
      [to],
    ),
  ]);
  return { days: days.rows, hours: hours.rows };
};

/** Products by gross profit between two business days. */
exports.getProducts = async (from, to) => {
  const { rows } = await pool.query(
    `SELECT pr.id, pr.name,
            SUM(ri.quantity * s.sign)::int                                   AS quantity,
            SUM(ri.quantity * ri.price * s.sign)                             AS sales,
            SUM(ri.quantity * (ri.price - COALESCE(pr.cost_price, 0)) * s.sign) AS profit,
            bool_or(COALESCE(pr.cost_price, 0) = 0)                          AS no_cost
     FROM round_items ri
     JOIN rounds r    ON r.id = ri.round_id
     JOIN bills b     ON b.id = r.bill_id
     JOIN products pr ON pr.id = ri.product_id
     CROSS JOIN LATERAL (SELECT CASE WHEN COALESCE(ri.is_return, false) THEN -1 ELSE 1 END AS sign) s
     WHERE b.status <> 'void' AND ${BD("r.created_at")} BETWEEN $1::date AND $2::date
     GROUP BY pr.id, pr.name
     HAVING SUM(ri.quantity * ri.price * s.sign) > 0
     ORDER BY profit DESC`,
    [from, to],
  );
  return rows;
};

/**
 * Best sellers of the last 30 days (to `to`) that are out of stock now.
 * `tracked` is false when no active product has stock above zero: stock is
 * not being kept, so "out of stock" would mean nothing.
 */
exports.getStockOuts = async (to) => {
  const tracked = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM products_with_stock WHERE active AND current_stock > 0) AS tracked`,
  );
  if (!tracked.rows[0].tracked) return { tracked: false, rows: [] };
  const { rows } = await pool.query(
    `WITH sellers AS (
       SELECT ri.product_id, SUM(ri.quantity * ri.price) AS sales30
       FROM round_items ri JOIN rounds r ON r.id = ri.round_id JOIN bills b ON b.id = r.bill_id
       WHERE b.status <> 'void' AND ${BD("r.created_at")} BETWEEN $1::date - 29 AND $1::date
       GROUP BY ri.product_id ORDER BY sales30 DESC LIMIT 30)
     SELECT p.id, p.name, round(s.sales30 / 30) AS daily_sales, p.current_stock
     FROM sellers s JOIN products_with_stock p ON p.id = s.product_id
     WHERE p.active AND COALESCE(p.current_stock, 0) <= 0
     ORDER BY s.sales30 DESC`,
    [to],
  );
  return { tracked: true, rows };
};

/**
 * Books: cash and bank balances now (10xx current assets) and operating
 * costs posted in the period. Both empty when the ledger has no such lines.
 */
exports.getBooks = async (from, to) => {
  const [cash, opex] = await Promise.all([
    pool.query(
      `SELECT COUNT(jl.id)::int AS lines, COALESCE(SUM(jl.debit - jl.credit), 0) AS balance
       FROM chart_of_accounts a JOIN journal_lines jl ON jl.account_id = a.id
       WHERE a.code LIKE '10%'`,
    ),
    pool.query(
      `SELECT COUNT(jl.id)::int AS lines, COALESCE(SUM(jl.debit - jl.credit), 0) AS amount
       FROM chart_of_accounts a
       JOIN journal_lines jl   ON jl.account_id = a.id
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE a.account_class = 'operating_cost'
         AND je.entry_date BETWEEN $1::date AND $2::date`,
      [from, to],
    ),
  ]);
  return { cash: cash.rows[0], opex: opex.rows[0] };
};
