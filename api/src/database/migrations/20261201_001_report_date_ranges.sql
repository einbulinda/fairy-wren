-- ============================================================================
-- Migration: financial reports honour their date range
-- Date: 2026-12-01
--
-- 1. rpc_income_statement ignored the chosen dates. Its date filter sat on
--    the LEFT JOIN to journal_entries, but journal_lines was joined without
--    one, so every line ever posted was summed: any period (even a future
--    one) showed the all-time income, costs and expenses. The Cash Flow
--    statement takes its net income from this function, so it was wrong too.
--    Fixed the way rpc_trial_balance already does it: lines and entries are
--    joined together, inside the date filter, before the account join.
--    Nothing else changes (computed Opening/Closing Inventory rows included).
--
-- 2. rpc_account_ledger's running balance started at zero on the first day
--    of the range, so the "balance" (and the ledger page's closing balance)
--    was only the period's movement. It now starts from the balance brought
--    forward from before the start date. Same sign convention (debit − credit).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_income_statement(p_start_date date, p_end_date date)
 RETURNS TABLE(account_id uuid, account_code character varying, account_name character varying, account_class character varying, parent_id uuid, normal_balance character varying, is_control_account boolean, balance numeric, is_computed boolean)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_cos_parent_id UUID;
    v_opening_inventory NUMERIC;
    v_closing_inventory NUMERIC;
    v_5002_balance NUMERIC;
BEGIN
    /* Resolve the Cost of Sales parent account */
    SELECT id INTO v_cos_parent_id
    FROM chart_of_accounts WHERE code = '5000';

    /* Get cumulative balance of manual Opening Inventory account (5002).
       This was posted as DR 5002 / CR Bank for historical opening balances
       and never hit the inventory asset accounts (4001-4014).
       We fold it into the computed Opening/Closing Inventory values. */
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
    INTO v_5002_balance
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = (SELECT id FROM chart_of_accounts WHERE code = '5002');

    /* Compute Opening Inventory: inventory asset GL balances before start date
       + the 5002 manual opening balance */
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0) + v_5002_balance
    INTO v_opening_inventory
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id IN (SELECT DISTINCT inventory_account_id FROM inventory_items)
      AND je.entry_date < p_start_date;

    /* Compute Closing Inventory: inventory asset GL balances through end date
       + the 5002 manual opening balance */
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0) + v_5002_balance
    INTO v_closing_inventory
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id IN (SELECT DISTINCT inventory_account_id FROM inventory_items)
      AND je.entry_date <= p_end_date;

    RETURN QUERY

    /* ---- Regular income/expense accounts (period movements only) ---- */
    SELECT
        coa.id AS account_id,
        coa.code::varchar AS account_code,
        coa.name::varchar AS account_name,
        coa.account_class::varchar,
        coa.parent_id,
        coa.normal_balance::varchar,
        coa.is_control_account,
        CASE
            WHEN coa.normal_balance = 'credit'
                THEN COALESCE(SUM(jl.credit - jl.debit), 0)
            ELSE COALESCE(SUM(jl.debit - jl.credit), 0)
        END AS balance,
        false AS is_computed
    FROM chart_of_accounts coa
    LEFT JOIN (
        journal_lines jl
        JOIN journal_entries je ON je.id = jl.journal_entry_id
            AND je.entry_date >= p_start_date
            AND je.entry_date <= p_end_date
    ) ON jl.account_id = coa.id
    WHERE coa.account_class IN (
            'income', 'cost_of_sales', 'expense',
            'finance_cost', 'admin_cost', 'operating_cost'
        )
        AND coa.active = true
    GROUP BY coa.id, coa.code, coa.name, coa.account_class,
             coa.parent_id, coa.normal_balance, coa.is_control_account
    HAVING COALESCE(SUM(ABS(jl.debit) + ABS(jl.credit)), 0) != 0
        OR coa.parent_id IS NULL
        OR coa.is_control_account = true

    UNION ALL

    /* ---- Opening Inventory (computed, sorts before 5003) ---- */
    SELECT
        '00000000-0000-0000-0000-000000000001'::uuid,
        '5001'::varchar,
        'Opening Inventory'::varchar,
        'cost_of_sales'::varchar,
        v_cos_parent_id,
        'debit'::varchar,
        false,
        v_opening_inventory,
        true

    UNION ALL

    /* ---- Closing Inventory (computed, sorts after 5003) ---- */
    SELECT
        '00000000-0000-0000-0000-000000000002'::uuid,
        '5099'::varchar,
        'Closing Inventory'::varchar,
        'cost_of_sales'::varchar,
        v_cos_parent_id,
        'credit'::varchar,
        false,
        v_closing_inventory,
        true

    ORDER BY account_code;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_account_ledger(p_account_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(entry_date date, reference text, description text, debit numeric, credit numeric, running_balance numeric)
 LANGUAGE sql
 STABLE
AS $function$
  WITH opening AS (
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS balance
    FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = p_account_id
      AND je.entry_date < p_start_date
  )
  SELECT
    je.entry_date,
    je.reference,
    COALESCE(je.description, ''),
    jl.debit,
    jl.credit,
    (SELECT balance FROM opening)
      + SUM(jl.debit - jl.credit) OVER (ORDER BY je.entry_date, je.id) AS running_balance
  FROM journal_lines jl
  JOIN journal_entries je ON je.id = jl.journal_entry_id
  WHERE jl.account_id = p_account_id
    AND je.entry_date BETWEEN p_start_date AND p_end_date
  ORDER BY je.entry_date, je.id;
$function$;
