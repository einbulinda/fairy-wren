-- ============================================================================
-- Migration: M-Pesa prompt for several bills of one customer (batch)
-- Date: 2026-12-05
--
-- The POS groups open bills by customer and can send one M-Pesa prompt for
-- the group's total. The group becomes a batch with its own temporary
-- reference: "FB" + 4 characters (same shuffle as invoice numbers, own
-- sequence, so it is never an invoice number and never issued twice). The
-- reference is the prompt's account reference, so it shows on the customer's
-- M-Pesa SMS; a till payment that carries it is applied to the batch too.
--
-- Money paid against a batch is split over its bills, oldest first, each up
-- to what it can still take, in one allocate_mpesa_transaction() call (one
-- M-Pesa payment, one payment line per bill). Bills paid or closed meanwhile
-- are skipped; anything left over stays open for the cashier.
--
--   * mpesa_stk_batches / mpesa_stk_batch_bills: the batch and its bills.
--   * mpesa_stk_requests: a prompt is for a bill OR a batch (bill_id or batch_id).
--   * mpesa_apply_to_batch(): the split; mpesa_stk_apply_to_bill() uses it
--     for batch prompts (callback and IPN paths alike).
--   * link_mpesa_ipn_to_stk(): FB references are recognised (prompt match,
--     and a till payment quoting the reference without a prompt).
-- ============================================================================

-- ── 1. Reference ────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public.mpesa_stk_batch_seq MINVALUE 1 MAXVALUE 1048576 NO CYCLE;

CREATE OR REPLACE FUNCTION public.next_stk_batch_reference()
RETURNS text LANGUAGE plpgsql AS $function$
BEGIN
    RETURN 'FB' || substr(invoice_number_for(nextval('mpesa_stk_batch_seq')), 3);
EXCEPTION WHEN sequence_generator_limit_exceeded THEN
    RAISE EXCEPTION 'MPESA_STK_BATCH_REFS_EXHAUSTED';
END;
$function$;

-- ── 2. Batches ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.mpesa_stk_batches (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reference      text NOT NULL DEFAULT next_stk_batch_reference(),
    customer_name  text,
    -- What the bills could take together when the batch was made.
    total          numeric(12, 2) NOT NULL CHECK (total > 0),
    created_by     uuid REFERENCES public.profiles(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT mpesa_stk_batches_reference_key UNIQUE (reference)
);

CREATE TABLE IF NOT EXISTS public.mpesa_stk_batch_bills (
    batch_id   uuid NOT NULL REFERENCES public.mpesa_stk_batches(id) ON DELETE CASCADE,
    bill_id    uuid NOT NULL REFERENCES public.bills(id),
    -- Order the payment is split in (oldest bill first).
    position   integer NOT NULL,
    -- What the bill could take when the batch was made.
    amount     numeric(12, 2) NOT NULL CHECK (amount > 0),
    PRIMARY KEY (batch_id, bill_id)
);
CREATE INDEX IF NOT EXISTS idx_mpesa_stk_batch_bills_bill ON public.mpesa_stk_batch_bills (bill_id);

-- ── 3. Prompts: a bill or a batch ───────────────────────────────────────────
ALTER TABLE public.mpesa_stk_requests ALTER COLUMN bill_id DROP NOT NULL;
ALTER TABLE public.mpesa_stk_requests
    ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES public.mpesa_stk_batches(id);

ALTER TABLE public.mpesa_stk_requests DROP CONSTRAINT IF EXISTS mpesa_stk_requests_target_check;
ALTER TABLE public.mpesa_stk_requests ADD CONSTRAINT mpesa_stk_requests_target_check
    CHECK ((bill_id IS NULL) <> (batch_id IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_stk_one_active_per_batch
    ON public.mpesa_stk_requests (batch_id)
    WHERE batch_id IS NOT NULL AND status IN ('pending', 'waiting');
CREATE INDEX IF NOT EXISTS idx_mpesa_stk_requests_batch
    ON public.mpesa_stk_requests (batch_id, created_at DESC) WHERE batch_id IS NOT NULL;

-- ── 4. Live updates carry the batch ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.notify_mpesa_stk_change()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.problem IS NOT DISTINCT FROM OLD.problem THEN
        RETURN NEW;
    END IF;
    PERFORM pg_notify('db_changes', json_build_object(
        'table', TG_TABLE_NAME,
        'event', TG_OP,
        'new', json_build_object(
            'id', NEW.id,
            'bill_id', NEW.bill_id,
            'batch_id', NEW.batch_id,
            'requested_by', NEW.requested_by,
            'amount', NEW.amount,
            'account_ref', NEW.account_ref,
            'status', NEW.status,
            'result_code', NEW.result_code,
            'result_desc', left(NEW.result_desc, 200),
            'mpesa_receipt', NEW.mpesa_receipt,
            'problem', left(NEW.problem, 200),
            'updated_at', NEW.updated_at
        ),
        'old', NULL
    )::text);
    RETURN NEW;
END;
$function$;

-- ── 5. Split a payment over a batch's bills ─────────────────────────────────
-- Oldest bill first, each up to what it can still take; bills paid or closed
-- meanwhile are skipped. One allocation call, so it all applies or none does.
-- Never raises for business reasons: returns why money was left open, or NULL.
CREATE OR REPLACE FUNCTION public.mpesa_apply_to_batch(p_batch_id uuid, p_txn_id uuid, p_user_id uuid)
RETURNS text LANGUAGE plpgsql AS $function$
DECLARE
    v_remaining numeric;
    v_left      numeric;
    v_amount    numeric;
    v_lines     jsonb := '[]'::jsonb;
    v_row       record;
BEGIN
    SELECT amount - allocated_amount INTO v_remaining
    FROM mpesa_transactions WHERE id = p_txn_id;

    IF v_remaining IS NULL OR v_remaining <= 0 THEN
        RETURN 'payment already matched';
    END IF;

    v_left := v_remaining;
    FOR v_row IN
        SELECT bb.bill_id, bt.payable_amount
        FROM mpesa_stk_batch_bills bb
        JOIN bills b        ON b.id = bb.bill_id
        JOIN bill_totals bt ON bt.bill_id = bb.bill_id
        WHERE bb.batch_id = p_batch_id
          AND b.status IN ('open', 'awaiting_confirmation')
          AND bt.payable_amount > 0
        ORDER BY bb.position
    LOOP
        EXIT WHEN v_left <= 0;
        v_amount := LEAST(v_left, v_row.payable_amount);
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'type', 'bill', 'bill_id', v_row.bill_id, 'amount', v_amount::text));
        v_left := v_left - v_amount;
    END LOOP;

    IF jsonb_array_length(v_lines) = 0 THEN
        RETURN 'the bills in this batch have no balance left';
    END IF;

    BEGIN
        PERFORM allocate_mpesa_transaction(p_txn_id, v_lines, p_user_id, NULL);
    EXCEPTION WHEN raise_exception THEN
        RETURN SQLERRM || COALESCE(': ' || NULLIF(PG_EXCEPTION_DETAIL, ''), '');
    END;

    IF v_left > 0 THEN
        RETURN format('applied %s over %s bills; %s left open for the cashier',
                      v_remaining - v_left, jsonb_array_length(v_lines), v_left);
    END IF;
    RETURN NULL;
END;
$function$;

-- ── 6. Apply money to a prompt's bill, or its batch ─────────────────────────
CREATE OR REPLACE FUNCTION public.mpesa_stk_apply_to_bill(p_req mpesa_stk_requests, p_txn_id uuid)
RETURNS text LANGUAGE plpgsql AS $function$
DECLARE
    v_remaining numeric;
    v_payable   numeric;
    v_amount    numeric;
BEGIN
    IF p_req.batch_id IS NOT NULL THEN
        RETURN mpesa_apply_to_batch(p_req.batch_id, p_txn_id, p_req.requested_by);
    END IF;

    SELECT amount - allocated_amount INTO v_remaining
    FROM mpesa_transactions WHERE id = p_txn_id;

    IF v_remaining <= 0 THEN
        RETURN 'payment already matched';
    END IF;

    SELECT payable_amount INTO v_payable FROM bill_totals WHERE bill_id = p_req.bill_id;
    v_amount := LEAST(v_remaining, COALESCE(v_payable, 0));
    IF v_amount <= 0 THEN
        RETURN 'bill has no balance left';
    END IF;

    BEGIN
        PERFORM allocate_mpesa_transaction(
            p_txn_id,
            jsonb_build_array(jsonb_build_object(
                'type', 'bill', 'bill_id', p_req.bill_id, 'amount', v_amount::text)),
            p_req.requested_by,
            NULL);
    EXCEPTION WHEN raise_exception THEN
        RETURN SQLERRM || COALESCE(': ' || NULLIF(PG_EXCEPTION_DETAIL, ''), '');
    END;

    IF v_amount < v_remaining THEN
        RETURN format('applied %s; %s left open for the cashier', v_amount, v_remaining - v_amount);
    END IF;
    RETURN NULL;
END;
$function$;

-- ── 7. Link a till IPN to a prompt (FW invoice or FB batch reference) ───────
-- As in 20261126_003, with batch references:
--   1–3. prompt matches by receipt or reference (FW… or FB…), as before;
--   4.   no prompt: an invoice number (FW…) pays that bill, a batch
--        reference (FB…) is split over the batch's bills.
CREATE OR REPLACE FUNCTION public.link_mpesa_ipn_to_stk(p_txn_id uuid)
RETURNS json LANGUAGE plpgsql AS $function$
DECLARE
    v_txn      mpesa_transactions%ROWTYPE;
    v_req      mpesa_stk_requests%ROWTYPE;
    v_ref      text;
    v_problem  text;
    v_inv      text;
    v_bill     bills%ROWTYPE;
    v_batch_id uuid;
    v_payable  numeric;
    v_amount   numeric;
    v_applied  numeric;
BEGIN
    SELECT * INTO v_txn FROM mpesa_transactions WHERE id = p_txn_id FOR UPDATE;
    IF NOT FOUND OR v_txn.source <> 'kcb_till' OR v_txn.status <> 'unallocated'
       OR v_txn.allocated_amount > 0 OR v_txn.stk_request_id IS NOT NULL THEN
        RETURN json_build_object('action', 'none');
    END IF;

    v_ref := upper(substring(concat_ws(' ', v_txn.bill_reference, v_txn.narration)
                             FROM '(?i)F[WB][0-9A-HJKMNP-TV-Z]{4}'));

    -- 1. By receipt
    SELECT * INTO v_req FROM mpesa_stk_requests
    WHERE mpesa_receipt IS NOT NULL
      AND (mpesa_receipt = v_txn.transaction_id
           OR v_txn.narration ILIKE '%' || mpesa_receipt || '%')
    LIMIT 1 FOR UPDATE;

    -- 2. Paid prompt of this reference → this IPN is its copy
    IF NOT FOUND AND v_ref IS NOT NULL THEN
        SELECT r.* INTO v_req FROM mpesa_stk_requests r
        WHERE r.account_ref = v_ref
          AND r.status = 'paid'
          AND r.paid_via = 'callback'   -- paid via an IPN: a second IPN is new money
          AND r.paid_amount = v_txn.amount
          AND r.mpesa_transaction_id IS NOT NULL
          AND r.mpesa_transaction_id <> v_txn.id
          AND NOT EXISTS (SELECT 1 FROM mpesa_transactions d
                          WHERE d.duplicate_of = r.mpesa_transaction_id)
        ORDER BY r.paid_at DESC
        LIMIT 1 FOR UPDATE;
    END IF;

    -- 3. Unpaid prompt of this reference for this amount
    IF NOT FOUND AND v_ref IS NOT NULL THEN
        SELECT r.* INTO v_req FROM mpesa_stk_requests r
        WHERE r.account_ref = v_ref
          AND r.status <> 'paid'
          AND r.amount = v_txn.amount
        ORDER BY (r.status IN ('pending', 'waiting')) DESC, r.created_at DESC
        LIMIT 1 FOR UPDATE;
    END IF;

    IF FOUND THEN
        IF v_req.status = 'paid' AND v_req.mpesa_transaction_id IS NOT NULL
           AND v_req.mpesa_transaction_id <> v_txn.id THEN
            UPDATE mpesa_transactions
            SET status = 'linked', duplicate_of = v_req.mpesa_transaction_id,
                stk_request_id = v_req.id, updated_at = now()
            WHERE id = v_txn.id;
            RETURN json_build_object('action', 'linked', 'request_id', v_req.id,
                                     'duplicate_of', v_req.mpesa_transaction_id);
        END IF;

        UPDATE mpesa_transactions SET stk_request_id = v_req.id, updated_at = now()
        WHERE id = v_txn.id;

        IF v_txn.amount <> v_req.amount THEN
            RETURN json_build_object('action', 'none', 'request_id', v_req.id, 'reason', 'amount differs');
        END IF;

        v_problem := mpesa_stk_apply_to_bill(v_req, v_txn.id);
        UPDATE mpesa_stk_requests
        SET status = 'paid', paid_via = 'ipn',
            mpesa_receipt = COALESCE(mpesa_receipt, v_txn.transaction_id),
            paid_amount = v_txn.amount, paid_at = v_txn.transaction_at,
            mpesa_transaction_id = v_txn.id, problem = v_problem, updated_at = now()
        WHERE id = v_req.id;
        RETURN json_build_object('action', 'applied', 'request_id', v_req.id, 'problem', v_problem);
    END IF;

    -- 4. Invoice number or batch reference in the bill reference (not the
    --    narration). Letters may not touch it on the left, nor letters/digits
    --    on the right, so "8040662#FWPD0Z", "8040662FWPD0Z" and "fwpd0z" match.
    v_inv := upper(substring(v_txn.bill_reference
                             FROM '(?i)(?:^|[^A-Z])(F[WB][0-9A-HJKMNP-TV-Z]{4})(?:$|[^0-9A-Z])'));

    -- 4b. Batch reference: split over the batch's bills.
    IF v_inv LIKE 'FB%' THEN
        SELECT id INTO v_batch_id FROM mpesa_stk_batches WHERE reference = v_inv;
        IF NOT FOUND THEN
            RETURN json_build_object('action', 'none', 'batch', v_inv, 'reason', 'no such batch');
        END IF;
        v_problem := mpesa_apply_to_batch(v_batch_id, v_txn.id, NULL);   -- automatic: no cashier
        SELECT allocated_amount INTO v_applied FROM mpesa_transactions WHERE id = v_txn.id;
        IF COALESCE(v_applied, 0) <= 0 THEN
            RETURN json_build_object('action', 'none', 'batch', v_inv, 'batch_id', v_batch_id,
                                     'reason', v_problem);
        END IF;
        RETURN json_build_object('action', 'applied_batch', 'batch', v_inv, 'batch_id', v_batch_id,
                                 'amount', v_applied, 'left_open', v_txn.amount - v_applied,
                                 'problem', v_problem);
    END IF;

    -- 4a. Invoice number: pay that bill.
    IF v_inv IS NOT NULL THEN
        SELECT * INTO v_bill FROM bills WHERE invoice_number = v_inv FOR UPDATE;
        IF NOT FOUND THEN
            RETURN json_build_object('action', 'none', 'invoice', v_inv, 'reason', 'no such invoice');
        END IF;
        IF v_bill.status NOT IN ('open', 'awaiting_confirmation') THEN
            RETURN json_build_object('action', 'none', 'invoice', v_inv, 'bill_id', v_bill.id,
                                     'reason', 'bill is ' || v_bill.status);
        END IF;

        SELECT payable_amount INTO v_payable FROM bill_totals WHERE bill_id = v_bill.id;
        v_amount := LEAST(v_txn.amount, COALESCE(v_payable, 0));
        IF v_amount <= 0 THEN
            RETURN json_build_object('action', 'none', 'invoice', v_inv, 'bill_id', v_bill.id,
                                     'reason', 'bill has no balance left');
        END IF;

        BEGIN
            PERFORM allocate_mpesa_transaction(
                v_txn.id,
                jsonb_build_array(jsonb_build_object(
                    'type', 'bill', 'bill_id', v_bill.id, 'amount', v_amount::text)),
                NULL,   -- automatic: no cashier
                NULL);
        EXCEPTION WHEN raise_exception THEN
            RETURN json_build_object('action', 'none', 'invoice', v_inv, 'bill_id', v_bill.id,
                'reason', SQLERRM || COALESCE(': ' || NULLIF(PG_EXCEPTION_DETAIL, ''), ''));
        END;

        RETURN json_build_object('action', 'applied_invoice', 'invoice', v_inv, 'bill_id', v_bill.id,
                                 'amount', v_amount, 'left_open', v_txn.amount - v_amount);
    END IF;

    -- Safety net: same phone and amount as a prompt paid in the last 10 min.
    SELECT * INTO v_req FROM mpesa_stk_requests r
    WHERE r.status = 'paid'
      AND r.phone = v_txn.msisdn
      AND r.paid_amount = v_txn.amount
      AND r.paid_at BETWEEN v_txn.transaction_at - interval '10 minutes'
                        AND v_txn.transaction_at + interval '10 minutes'
      AND r.mpesa_transaction_id IS NOT NULL
      AND r.mpesa_transaction_id <> v_txn.id
      AND NOT EXISTS (SELECT 1 FROM mpesa_transactions d
                      WHERE d.duplicate_of = r.mpesa_transaction_id
                         OR d.possible_duplicate_of = r.mpesa_transaction_id)
    ORDER BY abs(extract(epoch FROM r.paid_at - v_txn.transaction_at))
    LIMIT 1;

    IF FOUND THEN
        UPDATE mpesa_transactions
        SET possible_duplicate_of = v_req.mpesa_transaction_id, updated_at = now()
        WHERE id = v_txn.id;
        RETURN json_build_object('action', 'flagged', 'request_id', v_req.id,
                                 'possible_duplicate_of', v_req.mpesa_transaction_id);
    END IF;

    RETURN json_build_object('action', 'none');
END;
$function$;
