-- Pending bills by customer: amount outstanding, waiter and how long the bills
-- have been open. Written for pgAdmin's Query Tool.
--
-- Running the whole file (F5) shows the last query: pending bills by customer.
-- To see another one, highlight that query alone and press F5. Each query
-- stands on its own. To save a result, use the "Save results to file" button
-- in the Data Output panel.
--
-- Read-only. "Pending" = status open or awaiting_confirmation with something
-- still owed (written-off and voided bills are left out).
-- Customer: the linked customer account's name when there is one, else the
-- name typed on the bill, grouped ignoring case and extra spaces.
-- Waiter: the bill's owner (who carries the debt, after any transfer), else
-- the staff member who opened it. Days are counted in Nairobi time.


-- 1. Totals ------------------------------------------------------------------
WITH pending_bills AS (
    SELECT
        lower(regexp_replace(COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(b.customer_name), ''), '(no name)'), '\s+', ' ', 'g')) AS customer_key,
        (now() AT TIME ZONE 'Africa/Nairobi')::date
          - (b.created_at AT TIME ZONE 'Africa/Nairobi')::date AS days_open,
        bt.balance_due AS outstanding
    FROM bills b
    JOIN bill_totals bt   ON bt.bill_id = b.id
    LEFT JOIN customers c ON c.id = b.customer_id
    WHERE b.status IN ('open', 'awaiting_confirmation')
      AND bt.balance_due > 0
)
SELECT
    count(DISTINCT customer_key)                                          AS customers,
    count(*)                                                              AS bills,
    round(sum(outstanding), 2)                                            AS outstanding,
    round(avg(days_open), 1)                                              AS avg_days_open,
    round(sum(outstanding * days_open) / NULLIF(sum(outstanding), 0), 1)  AS avg_days_by_amount,
    max(days_open)                                                        AS oldest_days
FROM pending_bills;


-- 2. Bill detail, by customer then oldest first ----------------------------
WITH pending_bills AS (
    SELECT
        b.invoice_number,
        COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(b.customer_name), ''), '(no name)') AS customer,
        lower(regexp_replace(COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(b.customer_name), ''), '(no name)'), '\s+', ' ', 'g')) AS customer_key,
        COALESCE(ow.name, cu.name, '(unknown)')                AS waiter,
        b.status,
        (b.created_at AT TIME ZONE 'Africa/Nairobi')::date     AS opened_on,
        (now() AT TIME ZONE 'Africa/Nairobi')::date
          - (b.created_at AT TIME ZONE 'Africa/Nairobi')::date AS days_open,
        bt.total,
        bt.amount_paid,
        bt.pending_amount,
        bt.balance_due                                         AS outstanding
    FROM bills b
    JOIN bill_totals bt   ON bt.bill_id = b.id
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN profiles ow ON ow.id = b.owner_id
    LEFT JOIN profiles cu ON cu.id = b.created_by
    WHERE b.status IN ('open', 'awaiting_confirmation')
      AND bt.balance_due > 0
)
SELECT
    customer,
    waiter,
    invoice_number,
    status,
    opened_on,
    days_open,
    total,
    amount_paid,
    pending_amount AS awaiting_confirmation,
    outstanding
FROM pending_bills
ORDER BY customer_key, days_open DESC;


-- 3. Pending bills by customer, largest balance first -----------------------
WITH pending_bills AS (
    SELECT
        COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(b.customer_name), ''), '(no name)') AS customer,
        lower(regexp_replace(COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(b.customer_name), ''), '(no name)'), '\s+', ' ', 'g')) AS customer_key,
        COALESCE(ow.name, cu.name, '(unknown)')                AS waiter,
        (b.created_at AT TIME ZONE 'Africa/Nairobi')::date     AS opened_on,
        (now() AT TIME ZONE 'Africa/Nairobi')::date
          - (b.created_at AT TIME ZONE 'Africa/Nairobi')::date AS days_open,
        bt.pending_amount,
        bt.balance_due                                         AS outstanding
    FROM bills b
    JOIN bill_totals bt   ON bt.bill_id = b.id
    LEFT JOIN customers c ON c.id = b.customer_id
    LEFT JOIN profiles ow ON ow.id = b.owner_id
    LEFT JOIN profiles cu ON cu.id = b.created_by
    WHERE b.status IN ('open', 'awaiting_confirmation')
      AND bt.balance_due > 0
)
SELECT
    min(customer)                                                         AS customer,
    -- every waiter holding a bill for this customer
    string_agg(DISTINCT waiter, ', ' ORDER BY waiter)                     AS waiters,
    count(*)                                                              AS bills,
    round(sum(outstanding), 2)                                            AS outstanding,
    round(sum(pending_amount), 2)                                         AS awaiting_confirmation,
    round(avg(days_open), 1)                                              AS avg_days_open,
    -- average weighted by amount: how old the money owed is
    round(sum(outstanding * days_open) / sum(outstanding), 1)             AS avg_days_by_amount,
    max(days_open)                                                        AS oldest_days,
    min(opened_on)                                                        AS oldest_bill_date,
    round(sum(outstanding) FILTER (WHERE days_open <= 7), 2)              AS "0-7 days",
    round(sum(outstanding) FILTER (WHERE days_open BETWEEN 8 AND 30), 2)  AS "8-30 days",
    round(sum(outstanding) FILTER (WHERE days_open BETWEEN 31 AND 60), 2) AS "31-60 days",
    round(sum(outstanding) FILTER (WHERE days_open > 60), 2)              AS "60+ days"
FROM pending_bills
GROUP BY customer_key
ORDER BY sum(outstanding) DESC, max(days_open) DESC;
