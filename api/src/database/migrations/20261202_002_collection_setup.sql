-- ============================================================================
-- Migration: Collection checkpoint setup (stage 2)
-- Date: 2026-12-02
--
--   * profiles.email: every user's address (Owners receive the collection
--     notifications; others for later use). Required by the API on create
--     and once set; nullable here so existing users can be completed in ERP.
--     Unique regardless of case.
--   * profiles.credit_limit: the most a waiter may owe across the bills they
--     own before an Owner must approve their collection plan. Existing users
--     get KSh 5,000. Owners are exempt (the value is ignored for them).
--   * profiles.credit_limit_revoked_*: set when a debt lapses past its
--     extension (stage 5): the user can't use the POS until an Owner resets it.
--   * settings: collection policy (cut-off date, windows, business day).
--   * 7209 Bad Debts: expense for bills an Owner writes off (stage 6).
-- ============================================================================

-- ── 1. Users ────────────────────────────────────────────────────────────────
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS email text,
    ADD COLUMN IF NOT EXISTS credit_limit numeric(12, 2) NOT NULL DEFAULT 5000,
    ADD COLUMN IF NOT EXISTS credit_limit_revoked_at timestamptz,
    ADD COLUMN IF NOT EXISTS credit_limit_revoked_by uuid REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS credit_limit_revoked_reason text;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_credit_limit_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_credit_limit_check CHECK (credit_limit >= 0);

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_email_format_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_email_format_check
    CHECK (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_email
    ON public.profiles (lower(email)) WHERE email IS NOT NULL;

-- ── 2. Collection policy (ERP → Settings) ───────────────────────────────────
INSERT INTO public.settings (key, value) VALUES
    -- Bills opened before this date count their settlement window from it.
    ('collection_cutoff_date',        '2026-12-01'),
    -- A bill must be settled within this many days of opening …
    ('collection_max_days',           '5'),
    -- … and may be extended once, with an Owner's approval, by at most this many.
    ('collection_extension_max_days', '5'),
    -- Business day: 09:00 to 05:00 the next morning (05:00–09:00 belongs to
    -- the night that just ended). The checkpoint starts at business_day_start.
    ('business_day_start',            '09:00'),
    ('business_day_end',              '05:00'),
    -- Pre-filled limit when creating a user in ERP.
    ('default_credit_limit',          '5000')
ON CONFLICT (key) DO NOTHING;

-- ── 3. Bad debts account ────────────────────────────────────────────────────
INSERT INTO public.chart_of_accounts (code, name, account_class, normal_balance, is_control_account, active)
SELECT '7209', 'Bad Debts', 'operating_cost', 'debit', false, true
WHERE NOT EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE code = '7209');
