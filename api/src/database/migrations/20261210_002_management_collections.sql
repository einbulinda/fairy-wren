-- ============================================================================
-- Migration: Management collection checkpoint
-- Date: 2026-12-10
--
-- Management (Owners, or a role with the manage_collections permission) can
-- take over the collection of an open bill from the ERP: who is responsible
-- for collecting it, the customer's contact, remarks and a due date.
--
--   * bill_collection_assignments: one active row per bill (released_at IS
--     NULL). Releasing it ("Return to staff") hands the bill back.
--   * A bill with an active assignment leaves the owner's POS checkpoint: it
--     needs no plan, does not count against their credit limit and does not
--     lapse against them (enforce_collection_lapses skips it).
--   * Permission manage_collections ("Manage Collections", System Roles):
--     given to no role here; Owners and admins always have it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.bill_collection_assignments (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bill_id                uuid NOT NULL REFERENCES public.bills(id),
    -- A staff member, or someone else named in responsible_name.
    responsible_profile_id uuid REFERENCES public.profiles(id),
    responsible_name       text NOT NULL CHECK (length(btrim(responsible_name)) > 0),
    customer_contact       text,
    remarks                text NOT NULL,
    due_date               date NOT NULL,
    created_by             uuid NOT NULL REFERENCES public.profiles(id),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_by             uuid REFERENCES public.profiles(id),
    updated_at             timestamptz,
    released_by            uuid REFERENCES public.profiles(id),
    released_at            timestamptz,
    release_note           text
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bill_collection_assignments_active
    ON public.bill_collection_assignments (bill_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bill_collection_assignments_due
    ON public.bill_collection_assignments (due_date) WHERE released_at IS NULL;

-- Lapses (migration 20261203_001), now skipping bills management took over.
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
          -- Management took the bill over: it no longer lapses against the staff member.
          AND NOT EXISTS (SELECT 1 FROM bill_collection_assignments a
                           WHERE a.bill_id = b.id AND a.released_at IS NULL)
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

