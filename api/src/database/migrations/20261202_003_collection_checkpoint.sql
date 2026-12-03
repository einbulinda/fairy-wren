-- ============================================================================
-- Migration: Daily collection checkpoint (stage 3)
-- Date: 2026-12-02
--
-- Every POS user except Owners, at their first login of the business day,
-- reviews the previous night's bills and gives each of their own open bills
-- a collection plan (reason + settlement date) unless they clear it by
-- M-Pesa prompt. Plans within the user's credit limit are approved
-- automatically; over the limit, or any extension, waits for an Owner.
--
--   * business_date(ts): the business day a moment belongs to. A day starts
--     at settings.business_day_start (09:00) and runs to the next morning,
--     so 05:00–09:00 still belongs to the night that just ended.
--   * bill_collection_due(bill): when the bill must be settled: its business
--     date (or the cut-off date, if later) + collection_max_days, or the
--     approved extension date.
--   * collection_checkpoints: one per user per business day.
--   * collection_plans: one per open bill in a checkpoint.
--   * bills.collection_extended_until: set when an Owner approves an
--     extension (stage 4); a bill can be extended once.
--   * settings.collection_checkpoint_mode: off | record | enforce.
--     record = staff submit plans but are not blocked (rollout week);
--     enforce = the POS stays closed until the checkpoint is approved.
-- ============================================================================

-- ── 1. Business day ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.business_day_start()
RETURNS time LANGUAGE sql STABLE AS $function$
    SELECT COALESCE((SELECT value FROM settings WHERE key = 'business_day_start')::time, '09:00'::time);
$function$;

CREATE OR REPLACE FUNCTION public.business_date(p_ts timestamptz)
RETURNS date LANGUAGE sql STABLE AS $function$
    SELECT ((p_ts AT TIME ZONE 'Africa/Nairobi') - business_day_start()::interval)::date;
$function$;

-- ── 2. Settlement due date ──────────────────────────────────────────────────
ALTER TABLE public.bills
    ADD COLUMN IF NOT EXISTS collection_extended_until date;

CREATE OR REPLACE FUNCTION public.bill_collection_base_due(p_created_at timestamptz)
RETURNS date LANGUAGE sql STABLE AS $function$
    SELECT GREATEST(
               business_date(p_created_at),
               COALESCE((SELECT value FROM settings WHERE key = 'collection_cutoff_date')::date, business_date(p_created_at))
           )
           + COALESCE((SELECT value FROM settings WHERE key = 'collection_max_days')::int, 5);
$function$;

-- ── 3. Checkpoints and plans ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.collection_checkpoints (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           uuid NOT NULL REFERENCES public.profiles(id),
    business_date     date NOT NULL,
    status            text NOT NULL
                      CHECK (status IN ('cleared', 'auto_approved', 'pending', 'approved', 'rejected')),
    -- cleared = nothing owed; auto_approved = within limit, no extension;
    -- pending = waiting for an Owner; approved / rejected = Owner decided.
    total_outstanding numeric(12, 2) NOT NULL DEFAULT 0,
    credit_limit      numeric(12, 2),
    over_limit        boolean NOT NULL DEFAULT false,
    has_extension     boolean NOT NULL DEFAULT false,
    has_lapsed        boolean NOT NULL DEFAULT false,
    mode              text NOT NULL DEFAULT 'record',
    submitted_at      timestamptz NOT NULL DEFAULT now(),
    decided_by        uuid REFERENCES public.profiles(id),
    decided_at        timestamptz,
    decision_note     text,
    CONSTRAINT collection_checkpoints_one_per_day UNIQUE (user_id, business_date)
);

CREATE INDEX IF NOT EXISTS idx_collection_checkpoints_status
    ON public.collection_checkpoints (status, business_date DESC);

CREATE TABLE IF NOT EXISTS public.collection_plans (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    checkpoint_id  uuid NOT NULL REFERENCES public.collection_checkpoints(id) ON DELETE CASCADE,
    bill_id        uuid NOT NULL REFERENCES public.bills(id),
    owner_id       uuid NOT NULL REFERENCES public.profiles(id),
    kind           text NOT NULL CHECK (kind IN ('plan', 'extension', 'lapsed')),
    -- plan = settle by promised_date (≤ due date); extension = ask an Owner
    -- for a later date (once per bill); lapsed = past the extension, an
    -- Owner must decide.
    reason         text NOT NULL,
    promised_date  date,
    due_date       date NOT NULL,
    outstanding    numeric(12, 2) NOT NULL,
    status         text NOT NULL CHECK (status IN ('auto_approved', 'pending', 'approved', 'rejected')),
    decided_by     uuid REFERENCES public.profiles(id),
    decided_at     timestamptz,
    decision_note  text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT collection_plans_one_per_bill UNIQUE (checkpoint_id, bill_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_plans_bill ON public.collection_plans (bill_id, created_at DESC);

-- ── 4. Rollout switch ───────────────────────────────────────────────────────
INSERT INTO public.settings (key, value) VALUES ('collection_checkpoint_mode', 'record')
ON CONFLICT (key) DO NOTHING;
