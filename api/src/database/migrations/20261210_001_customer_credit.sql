-- Migration: customer credit profile
--
-- A customer profile now carries:
--   * credit_limit         what the customer may owe (NULL = no limit set)
--   * director_profile_id  the staff user (an owner/director) this customer is;
--                          a director's bills never show credit warnings
--   * aliases              other names staff type for them ("ein", "eins" for
--                          Einstein), so a typed name finds the profile
--
-- The credit score itself (average days to pay -> green / amber / red) is
-- worked out when asked, from bills and payments; the band limits are
-- settings so the owners can change them.

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(12,2)
    CHECK (credit_limit IS NULL OR credit_limit >= 0),
  ADD COLUMN IF NOT EXISTS director_profile_id UUID
    REFERENCES public.profiles(id) ON DELETE SET NULL;

-- One customer profile per director
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_director_profile
  ON public.customers(director_profile_id) WHERE director_profile_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.customer_aliases (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID        NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  alias       TEXT        NOT NULL CHECK (btrim(alias) <> ''),
  alias_key   TEXT        GENERATED ALWAYS AS (lower(btrim(alias))) STORED,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A typed name points to at most one customer
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_aliases_key ON public.customer_aliases(alias_key);
CREATE INDEX IF NOT EXISTS idx_customer_aliases_customer ON public.customer_aliases(customer_id);
CREATE INDEX IF NOT EXISTS idx_customers_name_key ON public.customers(lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_bills_customer_name_key ON public.bills(lower(btrim(customer_name)));

-- Names already linked to a profile in the CRM become its aliases, when the
-- name belongs to exactly one profile and isn't that profile's own name.
INSERT INTO public.customer_aliases (customer_id, alias)
SELECT DISTINCT ON (k.key) k.customer_id, k.alias
FROM (
  SELECT b.customer_id, btrim(b.customer_name) AS alias, lower(btrim(b.customer_name)) AS key
  FROM public.bills b
  WHERE b.customer_id IS NOT NULL AND btrim(COALESCE(b.customer_name, '')) <> ''
) k
JOIN public.customers c ON c.id = k.customer_id
WHERE k.key <> lower(btrim(c.name))
  AND k.key IN (
    SELECT lower(btrim(customer_name)) FROM public.bills
    WHERE customer_id IS NOT NULL
    GROUP BY 1 HAVING COUNT(DISTINCT customer_id) = 1)
ORDER BY k.key, k.alias
ON CONFLICT (alias_key) DO NOTHING;

-- Credit score bands: average days to pay, up to and including
INSERT INTO public.settings (key, value) VALUES
  ('credit_score_green_max_days', '7'),
  ('credit_score_amber_max_days', '30')
ON CONFLICT (key) DO NOTHING;
