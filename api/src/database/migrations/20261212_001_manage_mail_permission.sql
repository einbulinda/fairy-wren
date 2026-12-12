-- "Manage Mail" permission: read, send and delete the business mailbox (info@).
-- Until now any signed-in user, POS staff included, could call the mail API.
-- Owners have every permission anyway; listing it on their role makes User
-- Management -> System Roles show it as granted. Other roles get it there.
UPDATE public.system_roles
   SET permissions = permissions || '["manage_mail"]'::jsonb
 WHERE code = 'owner'
   AND NOT permissions ? 'manage_mail';
