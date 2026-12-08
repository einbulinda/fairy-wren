-- Migration: Z report payments = everything collected that day, on any bill
--
-- The payment breakdown counted only payments on bills opened that day, so
-- money collected on older bills (debts settled, STK prompts, till payments)
-- never appeared in any day's breakdown. It now counts every confirmed payment
-- made on p_date, whatever day the bill was opened, the same rule the
-- outstanding movement already uses for "paid".
--
-- Each payment type also lists its bills (amount of that type paid that day,
-- bill date, total, paid to date, outstanding, items), so the POS and ERP
-- can show the detail without loading the day's bills separately.
-- Everything else in the report is unchanged.

CREATE OR REPLACE FUNCTION public.rpc_z_report(p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_result jsonb;
    v_bills_summary jsonb;
    v_payment_breakdown jsonb;
    v_category_sales jsonb;
    v_product_sales jsonb;
    v_server_performance jsonb;
    v_hourly_sales jsonb;
    v_voids jsonb;
    v_outstanding jsonb;
BEGIN
    /* ---- Bills summary by status ---- */
    SELECT jsonb_build_object(
        'total', COUNT(*),
        'completed', COUNT(*) FILTER (WHERE b.status = 'completed'),
        'open', COUNT(*) FILTER (WHERE b.status = 'open'),
        'void', COUNT(*) FILTER (WHERE b.status = 'void'),
        'awaiting', COUNT(*) FILTER (WHERE b.status = 'awaiting_confirmation'),
        'total_revenue', COALESCE(SUM(
            CASE WHEN b.status IN ('completed', 'open', 'awaiting_confirmation')
            THEN bt.computed_subtotal ELSE 0 END
        ), 0),
        'completed_revenue', COALESCE(SUM(
            CASE WHEN b.status = 'completed' THEN bt.computed_subtotal ELSE 0 END
        ), 0),
        'outstanding_revenue', COALESCE(SUM(
            CASE WHEN b.status IN ('open', 'awaiting_confirmation')
            THEN bt.computed_subtotal ELSE 0 END
        ), 0),
        'void_value', COALESCE(SUM(
            CASE WHEN b.status = 'void' THEN bt.computed_subtotal ELSE 0 END
        ), 0)
    ) INTO v_bills_summary
    FROM bills b
    LEFT JOIN v_bill_item_totals bt ON bt.bill_id = b.id
    WHERE b.created_at::date = p_date;

    /* ---- Payment breakdown by type: everything collected on p_date ---- */
    WITH
    day_payments AS (
        SELECT p.bill_id, p.payment_type, p.amount
        FROM payments p
        WHERE p.status = 'confirmed'
          AND p.created_at::date = p_date
    ),
    type_bills AS (
        SELECT
            dp.payment_type,
            dp.bill_id,
            SUM(dp.amount) AS amount
        FROM day_payments dp
        GROUP BY dp.payment_type, dp.bill_id
    ),
    bill_detail AS (
        SELECT
            b.id,
            jsonb_build_object(
                'id',             b.id,
                'invoice_number', b.invoice_number,
                'customer',       COALESCE(b.customer_name, 'Walk-in'),
                'server',         COALESCE(pf.name, '—'),
                'bill_date',      b.created_at::date,
                'status',         b.status,
                'bill_total',     COALESCE(bt.computed_subtotal, 0),
                'paid_total',     COALESCE(paid.total, 0),
                'outstanding',    GREATEST(COALESCE(bt.computed_subtotal, 0) - COALESCE(paid.total, 0), 0),
                'paid_today',     COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('payment_type', x.payment_type, 'amount', x.amount)
                                     ORDER BY x.amount DESC)
                    FROM (SELECT payment_type, SUM(amount) AS amount
                          FROM day_payments WHERE bill_id = b.id
                          GROUP BY payment_type) x), '[]'::jsonb),
                'items',          COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                               'name', pr.name, 'quantity', ri.quantity,
                               'amount', ri.quantity * ri.price
                                         * CASE WHEN COALESCE(ri.is_return, false) THEN -1 ELSE 1 END)
                           ORDER BY r.round_number, ri.id)
                    FROM rounds r
                    JOIN round_items ri ON ri.round_id = r.id
                    JOIN products pr    ON pr.id = ri.product_id
                    WHERE r.bill_id = b.id), '[]'::jsonb)
            ) AS detail
        FROM bills b
        LEFT JOIN v_bill_item_totals bt ON bt.bill_id = b.id
        LEFT JOIN profiles pf           ON pf.id = b.created_by
        LEFT JOIN (SELECT bill_id, SUM(amount) AS total
                   FROM payments WHERE status = 'confirmed'
                   GROUP BY bill_id) paid ON paid.bill_id = b.id
        WHERE b.id IN (SELECT bill_id FROM day_payments)
    ),
    per_type AS (
        SELECT
            tb.payment_type,
            SUM(tb.amount)                                          AS total_amount,
            (SELECT COUNT(*) FROM day_payments d WHERE d.payment_type = tb.payment_type) AS cnt,
            SUM(tb.amount) FILTER (WHERE b.created_at::date < p_date) AS earlier_amount,
            COUNT(*) FILTER (WHERE b.created_at::date < p_date)       AS earlier_bills,
            jsonb_agg(bd.detail || jsonb_build_object('amount', tb.amount)
                      ORDER BY tb.amount DESC)                      AS bills
        FROM type_bills tb
        JOIN bills b        ON b.id = tb.bill_id
        JOIN bill_detail bd ON bd.id = tb.bill_id
        GROUP BY tb.payment_type
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'payment_type',   pt.payment_type,
        'total_amount',   pt.total_amount,
        'count',          pt.cnt,
        'earlier_amount', COALESCE(pt.earlier_amount, 0),   -- collected on bills opened before p_date
        'earlier_bills',  pt.earlier_bills,
        'bills',          pt.bills
    ) ORDER BY pt.total_amount DESC), '[]'::jsonb)
    INTO v_payment_breakdown
    FROM per_type pt;

    /* ---- Category sales ---- */
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'category_name', cs.category_name,
        'total_quantity', cs.total_quantity,
        'total_sales', cs.total_sales
    ) ORDER BY cs.total_sales DESC), '[]'::jsonb)
    INTO v_category_sales
    FROM (
        SELECT
            c.name AS category_name,
            SUM(ri.quantity) AS total_quantity,
            SUM(ri.price * ri.quantity) AS total_sales
        FROM round_items ri
        JOIN rounds r ON r.id = ri.round_id
        JOIN bills b ON b.id = r.bill_id
        JOIN products p ON p.id = ri.product_id
        JOIN categories c ON c.id = p.category_id
        WHERE r.created_at::date = p_date
          AND b.status != 'void'
        GROUP BY c.name
    ) cs;

    /* ---- Product sales (top 20) ---- */
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'product_name', ps.product_name,
        'quantity', ps.total_qty,
        'sales', ps.total_sales
    ) ORDER BY ps.total_sales DESC), '[]'::jsonb)
    INTO v_product_sales
    FROM (
        SELECT
            p.name AS product_name,
            SUM(ri.quantity) AS total_qty,
            SUM(ri.price * ri.quantity) AS total_sales
        FROM round_items ri
        JOIN rounds r ON r.id = ri.round_id
        JOIN bills b ON b.id = r.bill_id
        JOIN products p ON p.id = ri.product_id
        WHERE r.created_at::date = p_date
          AND b.status != 'void'
        GROUP BY p.name
        ORDER BY total_sales DESC
        LIMIT 20
    ) ps;

    /* ---- Server performance ---- */
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'server_name', sp.server_name,
        'bills_count', sp.bills_count,
        'revenue', sp.revenue
    ) ORDER BY sp.revenue DESC), '[]'::jsonb)
    INTO v_server_performance
    FROM (
        SELECT
            pf.name AS server_name,
            COUNT(DISTINCT b.id) AS bills_count,
            COALESCE(SUM(ri.price * ri.quantity), 0) AS revenue
        FROM bills b
        JOIN profiles pf ON pf.id = b.created_by
        LEFT JOIN rounds r ON r.bill_id = b.id
        LEFT JOIN round_items ri ON ri.round_id = r.id
        WHERE b.created_at::date = p_date
          AND b.status != 'void'
        GROUP BY pf.name
    ) sp;

    /* ---- Hourly sales distribution ---- */
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'hour', hs.hr,
        'revenue', hs.revenue,
        'orders', hs.orders
    ) ORDER BY hs.hr), '[]'::jsonb)
    INTO v_hourly_sales
    FROM (
        SELECT
            EXTRACT(HOUR FROM r.created_at) AS hr,
            SUM(ri.price * ri.quantity) AS revenue,
            COUNT(DISTINCT r.id) AS orders
        FROM rounds r
        JOIN round_items ri ON ri.round_id = r.id
        JOIN bills b ON b.id = r.bill_id
        WHERE r.created_at::date = p_date
          AND b.status != 'void'
        GROUP BY EXTRACT(HOUR FROM r.created_at)
    ) hs;

    /* ---- Voids detail ---- */
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'customer', COALESCE(b.customer_name, 'Walk-in'),
        'value', COALESCE(bt.computed_subtotal, 0),
        'created_by', pf.name,
        'items', (SELECT COUNT(*) FROM rounds r2 JOIN round_items ri2 ON ri2.round_id = r2.id WHERE r2.bill_id = b.id)
    ) ORDER BY bt.computed_subtotal DESC NULLS LAST), '[]'::jsonb)
    INTO v_voids
    FROM bills b
    LEFT JOIN v_bill_item_totals bt ON bt.bill_id = b.id
    LEFT JOIN profiles pf ON pf.id = b.created_by
    WHERE b.created_at::date = p_date
      AND b.status = 'void'
      AND COALESCE(bt.computed_subtotal, 0) > 0;

    /* ---- Outstanding bills movement ---- */
    --
    -- opening : ALL bills currently open/unpaid in the system that predate p_date.
    -- added   : Bills first created on p_date that are still open at end of day.
    -- paid    : Confirmed payments received on p_date against any pre-existing bill.
    -- closing : Live outstanding — all bills with status open/awaiting at end of day.
    --
    WITH
    confirmed_payments AS (
        SELECT
            bill_id,
            SUM(amount) FILTER (WHERE created_at::date <  p_date) AS paid_before,
            SUM(amount) FILTER (WHERE created_at::date =  p_date) AS paid_today
        FROM payments
        WHERE status = 'confirmed'
        GROUP BY bill_id
    ),
    bill_data AS (
        SELECT
            b.id,
            b.created_at::date                              AS bill_date,
            b.status,
            COALESCE(b.customer_name, 'Walk-in')            AS customer_name,
            COALESCE(pf.name, '—')                          AS server_name,
            COALESCE(bt.computed_subtotal, 0)               AS bill_total,
            COALESCE(cp.paid_before, 0)                     AS paid_before,
            COALESCE(cp.paid_today,  0)                     AS paid_today
        FROM bills b
        LEFT JOIN v_bill_item_totals bt ON bt.bill_id = b.id
        LEFT JOIN confirmed_payments cp ON cp.bill_id = b.id
        LEFT JOIN profiles pf           ON pf.id = b.created_by
        WHERE b.status != 'void'
    ),
    agg AS (
        SELECT
            COALESCE(SUM(GREATEST(bill_total - paid_before, 0))
                FILTER (WHERE bill_date < p_date
                          AND status IN ('open', 'awaiting_confirmation')), 0)          AS opening,
            COALESCE(SUM(GREATEST(bill_total - paid_before - paid_today, 0))
                FILTER (WHERE bill_date = p_date
                          AND status IN ('open', 'awaiting_confirmation')), 0)          AS added,
            COALESCE(SUM(paid_today)
                FILTER (WHERE bill_date < p_date AND paid_today > 0), 0)                AS paid,
            COALESCE(SUM(GREATEST(bill_total - paid_before - paid_today, 0))
                FILTER (WHERE status IN ('open', 'awaiting_confirmation')), 0)          AS closing,
            COUNT(*) FILTER (WHERE status IN ('open', 'awaiting_confirmation'))         AS open_count
        FROM bill_data
    ),
    added_bill_list AS (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id',          id,
            'customer',    customer_name,
            'server',      server_name,
            'bill_total',  bill_total,
            'paid',        paid_before + paid_today,
            'outstanding', GREATEST(bill_total - paid_before - paid_today, 0)
        ) ORDER BY bill_total DESC), '[]'::jsonb) AS data
        FROM bill_data
        WHERE bill_date = p_date
          AND status IN ('open', 'awaiting_confirmation')
    ),
    paid_bill_list AS (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id',          id,
            'customer',    customer_name,
            'server',      server_name,
            'bill_total',  bill_total,
            'paid_today',  paid_today,
            'outstanding', GREATEST(bill_total - paid_before - paid_today, 0)
        ) ORDER BY paid_today DESC), '[]'::jsonb) AS data
        FROM bill_data
        WHERE bill_date < p_date
          AND paid_today > 0
    )
    SELECT jsonb_build_object(
        'opening',     a.opening,
        'added',       a.added,
        'paid',        a.paid,
        'closing',     a.closing,
        'open_count',  a.open_count,
        'change_pct', CASE
            WHEN a.opening > 0
            THEN ROUND(((a.closing - a.opening) / a.opening * 100)::numeric, 1)
            ELSE NULL
        END,
        'added_bills', (SELECT data FROM added_bill_list),
        'paid_bills',  (SELECT data FROM paid_bill_list)
    ) INTO v_outstanding
    FROM agg a;

    /* ---- Assemble result ---- */
    v_result := jsonb_build_object(
        'report_date', p_date,
        'bills',       v_bills_summary,
        'payments',    v_payment_breakdown,
        'categories',  v_category_sales,
        'products',    v_product_sales,
        'servers',     v_server_performance,
        'hourly',      v_hourly_sales,
        'voids',       v_voids,
        'outstanding', v_outstanding
    );

    RETURN v_result;
END;
$function$;
