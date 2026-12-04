-- ============================================================================
-- Migration: Collection checkpoint trial period and partial saves
-- Date: 2026-12-04
--
--   * settings.collection_trial_end_date: last business day of the trial.
--     While collection_checkpoint_mode is 'record', the checkpoint is a trial
--     up to and including this date: it never blocks the POS and a waiter may
--     save plans for some bills only. From the next day 'record' acts as
--     'enforce' (POS closed until every open bill is accounted for, lapses
--     revoke limits). Empty = no end date (the trial runs until the mode is
--     changed by hand).
--   * collection_checkpoints.status 'partial': plans saved during the trial
--     without every bill accounted for. Never shown to the Owners for
--     approval; the waiter completes it later (it is replaced on submit).
-- ============================================================================

ALTER TABLE public.collection_checkpoints DROP CONSTRAINT IF EXISTS collection_checkpoints_status_check;
ALTER TABLE public.collection_checkpoints ADD CONSTRAINT collection_checkpoints_status_check
    CHECK (status IN ('cleared', 'auto_approved', 'pending', 'approved', 'rejected', 'partial'));

INSERT INTO public.settings (key, value) VALUES ('collection_trial_end_date', '')
ON CONFLICT (key) DO NOTHING;
