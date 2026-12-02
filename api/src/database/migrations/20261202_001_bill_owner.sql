-- ============================================================================
-- Migration: Bill ownership (stage 1 of the daily collection checkpoint)
-- Date: 2026-12-02
--
-- A bill belongs to the waiter holding the table (its owner), who may not be
-- the person who entered it: anyone can open a bill or add rounds on behalf
-- of another waiter. The owner carries the bill's debt.
--
--   * bills.owner_id: required. Existing bills belong to whoever opened them;
--     inserts that don't name an owner default to created_by (trigger), so
--     older code paths keep working.
--   * bill_owner_transfers: changing a bill's owner. A request becomes final
--     when EITHER the new owner accepts with their PIN OR an Owner (role)
--     approves it in ERP, whichever happens first. One pending request per
--     bill; a new request replaces it.
--   * rpc_outstanding_bills (ERP dashboard): "served by" is now the owner.
-- ============================================================================

-- ── 1. Owner ────────────────────────────────────────────────────────────────
ALTER TABLE public.bills ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES public.profiles(id);

UPDATE public.bills SET owner_id = created_by WHERE owner_id IS NULL;

ALTER TABLE public.bills ALTER COLUMN owner_id SET NOT NULL;

CREATE OR REPLACE FUNCTION public.bills_default_owner()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
    IF NEW.owner_id IS NULL THEN
        NEW.owner_id := NEW.created_by;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_bills_default_owner ON public.bills;
CREATE TRIGGER trg_bills_default_owner
    BEFORE INSERT ON public.bills
    FOR EACH ROW EXECUTE FUNCTION bills_default_owner();

CREATE INDEX IF NOT EXISTS idx_bills_owner_open
    ON public.bills (owner_id, created_at)
    WHERE status IN ('open', 'awaiting_confirmation');

-- ── 2. Ownership transfers ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bill_owner_transfers (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bill_id       uuid NOT NULL REFERENCES public.bills(id),
    from_owner    uuid NOT NULL REFERENCES public.profiles(id),
    to_owner      uuid NOT NULL REFERENCES public.profiles(id),
    requested_by  uuid NOT NULL REFERENCES public.profiles(id),
    note          text,
    status        text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'accepted', 'approved', 'rejected', 'cancelled')),
    -- accepted = new owner's PIN; approved/rejected = an Owner in ERP;
    -- cancelled = withdrawn, replaced by a newer request, or the bill closed.
    decided_by    uuid REFERENCES public.profiles(id),
    decided_at    timestamptz,
    decision_note text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT bill_owner_transfers_not_self CHECK (from_owner <> to_owner)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bill_owner_transfers_one_pending
    ON public.bill_owner_transfers (bill_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_bill_owner_transfers_status
    ON public.bill_owner_transfers (status, created_at DESC);

-- Final step of a transfer, shared by PIN acceptance and Owner approval.
-- First decision wins: a request that is no longer pending, or whose bill has
-- changed owner or closed since, is refused.
CREATE OR REPLACE FUNCTION public.decide_bill_owner_transfer(
    p_transfer_id uuid,
    p_decision    text,      -- 'accepted' | 'approved' | 'rejected' | 'cancelled'
    p_decided_by  uuid,
    p_note        text DEFAULT NULL
) RETURNS json LANGUAGE plpgsql AS $function$
DECLARE
    v_t    bill_owner_transfers%ROWTYPE;
    v_bill bills%ROWTYPE;
BEGIN
    IF p_decision NOT IN ('accepted', 'approved', 'rejected', 'cancelled') THEN
        RAISE EXCEPTION 'BILL_TRANSFER_INVALID_DECISION';
    END IF;

    SELECT * INTO v_t FROM bill_owner_transfers WHERE id = p_transfer_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BILL_TRANSFER_NOT_FOUND';
    END IF;
    IF v_t.status <> 'pending' THEN
        RAISE EXCEPTION 'BILL_TRANSFER_NOT_PENDING' USING DETAIL = v_t.status;
    END IF;

    SELECT * INTO v_bill FROM bills WHERE id = v_t.bill_id FOR UPDATE;

    IF p_decision IN ('accepted', 'approved') THEN
        IF v_bill.status NOT IN ('open', 'awaiting_confirmation') THEN
            UPDATE bill_owner_transfers
            SET status = 'cancelled', decided_by = p_decided_by, decided_at = now(),
                decision_note = 'bill is ' || v_bill.status
            WHERE id = v_t.id;
            RAISE EXCEPTION 'BILL_TRANSFER_BILL_CLOSED' USING DETAIL = v_bill.status;
        END IF;
        IF v_bill.owner_id <> v_t.from_owner THEN
            UPDATE bill_owner_transfers
            SET status = 'cancelled', decided_by = p_decided_by, decided_at = now(),
                decision_note = 'bill changed owner meanwhile'
            WHERE id = v_t.id;
            RAISE EXCEPTION 'BILL_TRANSFER_OWNER_CHANGED';
        END IF;

        UPDATE bills SET owner_id = v_t.to_owner, updated_by = p_decided_by WHERE id = v_bill.id;
    END IF;

    UPDATE bill_owner_transfers
    SET status = p_decision, decided_by = p_decided_by, decided_at = now(), decision_note = p_note
    WHERE id = v_t.id;

    RETURN json_build_object(
        'transfer_id', v_t.id,
        'bill_id', v_t.bill_id,
        'status', p_decision,
        'owner_id', CASE WHEN p_decision IN ('accepted', 'approved') THEN v_t.to_owner ELSE v_bill.owner_id END
    );
END;
$function$;

-- ── 3. ERP dashboard: outstanding bills are owed by the bill's owner ────────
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
    and b.status != 'void'
    and bf.outstanding_amount > 0
order by outstanding_amount desc;
$function$;
