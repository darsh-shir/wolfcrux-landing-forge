-- Switch for the machine-derived part (late / no-punch absent). Admin decisions in
-- Check-ins always sync to Leaves; machine-only results wait until this is turned on.
CREATE OR REPLACE FUNCTION public.checkin_leaves_auto_enabled() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT false $$;
