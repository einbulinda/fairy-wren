-- ============================================================================
-- Migration: Bad debts (collection checkpoint, stage 6)
-- Date: 2026-12-04
--
-- An Owner writes off a bill that can't be collected (typically one owned by
-- staff who have left):
--   * the bill's status becomes 'written_off' (no longer open or owed);
--   * journal: Dr 7209 Bad Debts / Cr 1201 A/R Open Bills for the balance;
--   * any recovery still proposed or confirmed for the bill is cancelled.
-- The sale itself stays in revenue (it was recognised at service).
-- ============================================================================

-- ── 1. Bill status ──────────────────────────────────────────────────────────
ALTER TABLE public.bills DROP CONSTRAINT IF EXISTS bills_status_check;
ALTER TABLE public.bills ADD CONSTRAINT bills_status_check
    CHECK (status::text = ANY (ARRAY['open', 'void', 'awaiting_confirmation', 'completed', 'cancelled', 'written_off']));

-- ── 2. Write-offs ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bad_debt_write_offs (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bill_id          uuid NOT NULL UNIQUE REFERENCES public.bills(id),
    owner_id         uuid REFERENCES public.profiles(id),   -- whose bill it was
    amount           numeric(12, 2) NOT NULL CHECK (amount > 0),
    reason           text NOT NULL,
    journal_entry_id uuid REFERENCES public.journal_entries(id),
    written_off_by   uuid NOT NULL REFERENCES public.profiles(id),
    created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bad_debt_write_offs_created ON public.bad_debt_write_offs (created_at DESC);

-- ── 3. Write a bill off ─────────────────────────────────────────────────────
-- Refuses bills that aren't open, have payments waiting for confirmation,
-- owe nothing, or were already recovered through payroll.
CREATE OR REPLACE FUNCTION public.write_off_bad_debt(p_bill_id uuid, p_by uuid, p_reason text)
RETURNS json LANGUAGE plpgsql AS $function$
DECLARE
    v_bill    record;
    v_totals  record;
    v_bad     uuid;
    v_ar      uuid;
    v_id      uuid;
    v_journal uuid;
    v_amount  numeric(12, 2);
    v_cancelled int;
BEGIN
    SELECT * INTO v_bill FROM bills WHERE id = p_bill_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BILL_NOT_FOUND';
    END IF;
    IF v_bill.status NOT IN ('open', 'awaiting_confirmation') THEN
        RAISE EXCEPTION 'BAD_DEBT_NOT_OPEN' USING DETAIL = format('bill %s is %s', v_bill.invoice_number, v_bill.status);
    END IF;

    SELECT * INTO v_totals FROM bill_totals WHERE bill_id = p_bill_id;
    IF v_totals.pending_amount > 0 THEN
        RAISE EXCEPTION 'BAD_DEBT_PENDING_PAYMENTS'
            USING DETAIL = format('bill %s has %s waiting for confirmation', v_bill.invoice_number, v_totals.pending_amount);
    END IF;
    v_amount := round(v_totals.balance_due, 2);
    IF v_amount < 1 THEN
        RAISE EXCEPTION 'BAD_DEBT_NOTHING_OWED' USING DETAIL = v_bill.invoice_number;
    END IF;
    IF EXISTS (SELECT 1 FROM staff_debt_recoveries WHERE bill_id = p_bill_id AND status = 'deducted') THEN
        RAISE EXCEPTION 'BAD_DEBT_RECOVERED' USING DETAIL = v_bill.invoice_number;
    END IF;

    SELECT id INTO v_bad FROM chart_of_accounts WHERE code = '7209';
    SELECT id INTO v_ar  FROM chart_of_accounts WHERE code = '1201';
    IF v_bad IS NULL OR v_ar IS NULL THEN
        RAISE EXCEPTION 'Missing GL account 7209 or 1201';
    END IF;

    v_id := gen_random_uuid();
    INSERT INTO journal_entries (entry_date, source_type, source_id, reference, description)
    VALUES (CURRENT_DATE, 'bad_debt', v_id, v_bill.invoice_number,
            format('Bad debt: bill %s (%s) written off - %s',
                   v_bill.invoice_number, COALESCE(v_bill.customer_name, 'no name'), left(p_reason, 200)))
    RETURNING id INTO v_journal;

    INSERT INTO journal_lines (journal_entry_id, account_id, debit, credit)
    VALUES (v_journal, v_bad, v_amount, 0),
           (v_journal, v_ar,  0,        v_amount);

    INSERT INTO bad_debt_write_offs (id, bill_id, owner_id, amount, reason, journal_entry_id, written_off_by)
    VALUES (v_id, p_bill_id, v_bill.owner_id, v_amount, p_reason, v_journal, p_by);

    UPDATE bills SET status = 'written_off', updated_by = p_by WHERE id = p_bill_id;

    UPDATE staff_debt_recoveries
    SET status = 'cancelled', decided_by = p_by, decided_at = now(),
        note = 'Bill written off as bad debt: ' || left(p_reason, 200)
    WHERE bill_id = p_bill_id AND status IN ('proposed', 'confirmed');
    GET DIAGNOSTICS v_cancelled = ROW_COUNT;

    RETURN json_build_object(
        'id', v_id,
        'bill_id', p_bill_id,
        'invoice_number', v_bill.invoice_number,
        'customer_name', v_bill.customer_name,
        'owner_id', v_bill.owner_id,
        'amount', v_amount,
        'journal_entry_id', v_journal,
        'recoveries_cancelled', v_cancelled
    );
END;
$function$;

-- ── 4. ERP dashboard: written-off bills are no longer outstanding ───────────
CREATE OR REPLACE FUNCTION public.rpc_outstanding_bills(p_start_date date, p_end_date date)
 RETURNS TABLE(bill_id uuid, bill_total numeric, paid_amount numeric, outstanding_amount numeric, customer_name text, served_by text, created_at timestamp with time zone, invoice_number text)
 LANGUAGE sql
 STABLE
AS $function$
select bf.bill_id,
    bf.bill_total,
    bf.paid_amount,
    bf.outstanding_amount,
    b.customer_name,
    p.name as served_by,
    b.created_at,
    b.invoice_number
from v_bill_financials bf
    join bills b on b.id = bf.bill_id
    left join profiles p on p.id = b.owner_id
where date(b.created_at) between p_start_date and p_end_date
    and b.status not in ('void', 'written_off')
    and bf.outstanding_amount > 0
order by outstanding_amount desc;
$function$;
