-- ============================================================================
-- Migration: Collection lapses (stage 5)
-- Date: 2026-12-03
--
-- A bill lapses when it is still owed after its final deadline: the Owner-
-- approved extension date, or (without one) its due date + the extension
-- window. In enforce mode a lapse:
--   * proposes a payroll recovery for what the bill still owes
--     (staff_debt_recoveries, confirmed by an Owner before payroll);
--   * revokes the owner's credit limit (POS closed until an Owner restores it).
-- A bill whose recovery an Owner has confirmed (or deducted) no longer
-- triggers revocation, so restoring the limit sticks.
-- ============================================================================

-- ── 1. Final deadline ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.bill_collection_final_deadline(p_created_at timestamptz, p_extended_until date)
RETURNS date LANGUAGE sql STABLE AS $function$
    SELECT COALESCE(
        p_extended_until,
        bill_collection_base_due(p_created_at)
            + COALESCE((SELECT value FROM settings WHERE key = 'collection_extension_max_days')::int, 5)
    );
$function$;

-- ── 2. Payroll recoveries ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_debt_recoveries (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid NOT NULL REFERENCES public.profiles(id),
    bill_id        uuid NOT NULL REFERENCES public.bills(id),
    amount         numeric(12, 2) NOT NULL CHECK (amount > 0),
    status         text NOT NULL DEFAULT 'proposed'
                   CHECK (status IN ('proposed', 'confirmed', 'deducted', 'cancelled')),
    -- proposed = raised by a lapse, waiting for an Owner;
    -- confirmed = to be recovered through payroll; deducted = recovered
    -- (payroll period noted); cancelled = not recovered (e.g. the bill was paid).
    reason         text NOT NULL,
    deadline       date NOT NULL,
    payroll_period text,
    note           text,
    decided_by     uuid REFERENCES public.profiles(id),
    decided_at     timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_debt_recoveries_active_bill
    ON public.staff_debt_recoveries (bill_id) WHERE status IN ('proposed', 'confirmed', 'deducted');
CREATE INDEX IF NOT EXISTS idx_staff_debt_recoveries_status
    ON public.staff_debt_recoveries (status, created_at DESC);

-- ── 3. Lapse enforcement ────────────────────────────────────────────────────
-- For every lapsed bill (optionally only one user's): propose a recovery if
-- none is active, and revoke the owner's limit unless a confirmed/deducted
-- recovery covers the bill. Owners are exempt. Returns what changed:
--   [{ user_id, user_name, revoked_now, bills: [{bill_id, invoice_number,
--      customer_name, owed, deadline, recovery_created}] }]
CREATE OR REPLACE FUNCTION public.enforce_collection_lapses(p_user_id uuid DEFAULT NULL)
RETURNS json LANGUAGE plpgsql AS $function$
DECLARE
    v_today   date := business_date(now());
    v_row     record;
    v_new     boolean;
    v_result  jsonb := '{}'::jsonb;
    v_entry   jsonb;
    v_revoked boolean;
BEGIN
    FOR v_row IN
        SELECT b.id AS bill_id, b.invoice_number, b.customer_name, b.owner_id,
               p.name AS user_name, p.credit_limit_revoked_at,
               bt.payable_amount AS owed,
               bill_collection_final_deadline(b.created_at, b.collection_extended_until) AS deadline,
               EXISTS (SELECT 1 FROM staff_debt_recoveries r
                        WHERE r.bill_id = b.id AND r.status IN ('confirmed', 'deducted')) AS covered,
               EXISTS (SELECT 1 FROM staff_debt_recoveries r
                        WHERE r.bill_id = b.id AND r.status IN ('proposed', 'confirmed', 'deducted')) AS has_recovery
        FROM bills b
        JOIN bill_totals bt ON bt.bill_id = b.id
        JOIN profiles p     ON p.id = b.owner_id
        WHERE b.status IN ('open', 'awaiting_confirmation')
          AND bt.payable_amount >= 1
          AND p.role <> 'owner'
          AND (p_user_id IS NULL OR b.owner_id = p_user_id)
          AND v_today > bill_collection_final_deadline(b.created_at, b.collection_extended_until)
        ORDER BY b.owner_id, b.created_at
    LOOP
        v_new := false;
        IF NOT v_row.has_recovery THEN
            INSERT INTO staff_debt_recoveries (user_id, bill_id, amount, reason, deadline)
            VALUES (v_row.owner_id, v_row.bill_id, v_row.owed,
                    format('Bill %s still owed after its final date %s', v_row.invoice_number, v_row.deadline),
                    v_row.deadline)
            ON CONFLICT DO NOTHING;
            v_new := FOUND;
        END IF;

        v_revoked := false;
        IF NOT v_row.covered THEN
            UPDATE profiles
            SET credit_limit_revoked_at = now(),
                credit_limit_revoked_reason = format('Bill %s (%s) still owed after its final date %s',
                                                     v_row.invoice_number, COALESCE(v_row.customer_name, 'no name'),
                                                     to_char(v_row.deadline, 'DD Mon YYYY')),
                credit_limit_revoked_by = NULL
            WHERE id = v_row.owner_id AND credit_limit_revoked_at IS NULL;
            v_revoked := FOUND;
        END IF;

        IF v_new OR v_revoked THEN
            v_entry := COALESCE(v_result -> v_row.owner_id::text,
                                jsonb_build_object('user_id', v_row.owner_id, 'user_name', v_row.user_name,
                                                   'revoked_now', false, 'bills', '[]'::jsonb));
            IF v_revoked THEN
                v_entry := jsonb_set(v_entry, '{revoked_now}', 'true'::jsonb);
            END IF;
            v_entry := jsonb_set(v_entry, '{bills}', (v_entry -> 'bills') || jsonb_build_object(
                'bill_id', v_row.bill_id, 'invoice_number', v_row.invoice_number,
                'customer_name', v_row.customer_name, 'owed', v_row.owed,
                'deadline', v_row.deadline, 'recovery_created', v_new));
            v_result := jsonb_set(v_result, ARRAY[v_row.owner_id::text], v_entry);
        END IF;
    END LOOP;

    RETURN COALESCE((SELECT json_agg(value) FROM jsonb_each(v_result)), '[]'::json);
END;
$function$;
