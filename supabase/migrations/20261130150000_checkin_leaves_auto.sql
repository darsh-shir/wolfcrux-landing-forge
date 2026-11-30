-- Leaves follow Check-ins automatically (owner's decision, 30 Nov 2026):
--  * the admin's Check-ins decision (Absent / Half day / Late / On time) always wins;
--  * otherwise the fingerprint machine decides: first punch after shift start + grace = Late
--    (as soon as the punch arrives); no punch on a working day = Absent once the day is over;
--  * leaves entered by hand in Leaves (source <> 'checkin') are never touched.
-- Raw punches stay untouched in biometric_attendance_logs.

-- Automatic absents only from this date (the machine went live for leave purposes).
CREATE OR REPLACE FUNCTION public.checkin_leaves_start() RETURNS date
LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-11-01' $$;

CREATE OR REPLACE FUNCTION public.sync_checkin_leave(p_user uuid, p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_uses boolean;
  v_join date;
  v_found boolean;
  ex_id uuid;
  ex_source text;
  o_id uuid;
  o_status text;
  o_checkin timestamptz;
  v_first timestamptz;
  v_shift record;
  v_mins integer;
  v_result text;
  v_note text;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF p_user IS NULL OR p_date IS NULL THEN RETURN; END IF;

  SELECT id, source INTO ex_id, ex_source FROM attendance_records WHERE user_id = p_user AND record_date = p_date;
  IF ex_id IS NOT NULL AND ex_source IS DISTINCT FROM 'checkin' THEN
    RETURN; -- entered by hand in Leaves
  END IF;

  SELECT id, status, checkin_at INTO o_id, o_status, o_checkin
  FROM checkin_overrides WHERE user_id = p_user AND punch_date = p_date;

  IF o_status IS NOT NULL THEN
    -- The admin decided.
    v_result := CASE o_status WHEN 'absent' THEN 'absent' WHEN 'half_day' THEN 'half_day' WHEN 'late' THEN 'late' ELSE NULL END;
    v_note := 'From Check-ins (admin)';
  ELSE
    SELECT employee_role, uses_biometric, joining_date, true INTO v_role, v_uses, v_join, v_found
    FROM profiles WHERE user_id = p_user;
    IF checkin_leaves_auto_enabled() AND v_found AND lower(coalesce(v_role, '')) IN ('trader', 'trainee') AND v_uses IS NOT FALSE THEN
      v_first := CASE WHEN o_id IS NOT NULL THEN o_checkin
                      ELSE (SELECT min(punch_timestamp) FROM biometric_attendance_logs WHERE employee_id = p_user AND punch_date = p_date) END;
      SELECT * INTO v_shift FROM attendance_shift_settings WHERE effective_from <= p_date ORDER BY effective_from DESC LIMIT 1;
      IF v_first IS NOT NULL THEN
        IF v_shift.shift_start IS NOT NULL THEN
          v_mins := (extract(hour FROM v_first AT TIME ZONE 'Asia/Kolkata') * 60 + extract(minute FROM v_first AT TIME ZONE 'Asia/Kolkata'))::int
                    - (extract(hour FROM v_shift.shift_start) * 60 + extract(minute FROM v_shift.shift_start))::int;
          -- Late after the grace minutes. A device punch long after the start is a
          -- check-out (missed check-in): left for the admin to decide.
          IF v_mins > coalesce(v_shift.grace_minutes, 0)
             AND (o_id IS NOT NULL OR v_mins < coalesce(v_shift.checkout_after_minutes, 240)) THEN
            v_result := 'late';
            v_note := 'From fingerprint machine (late)';
          END IF;
        END IF;
      ELSIF o_id IS NOT NULL THEN
        v_result := 'absent'; -- admin cleared the time without a status
        v_note := 'From Check-ins (admin)';
      ELSIF p_date < v_today
            AND p_date >= checkin_leaves_start()
            AND extract(isodow FROM p_date) < 6
            AND NOT EXISTS (SELECT 1 FROM holidays WHERE holiday_date = p_date)
            AND (v_join IS NULL OR p_date >= v_join)
            -- only once the person is on the machine (their first ever punch)
            AND p_date >= (SELECT min(punch_date) FROM biometric_attendance_logs WHERE employee_id = p_user) THEN
        v_result := 'absent';
        v_note := 'From fingerprint machine (no punch)';
      END IF;
    END IF;
  END IF;

  IF v_result IS NOT NULL THEN
    INSERT INTO attendance_records (user_id, record_date, status, is_deductible, notes, source)
    VALUES (p_user, p_date, v_result, v_result <> 'late', v_note, 'checkin')
    ON CONFLICT (user_id, record_date) DO UPDATE
      SET status = EXCLUDED.status, is_deductible = EXCLUDED.is_deductible, notes = EXCLUDED.notes, updated_at = now()
      WHERE attendance_records.source = 'checkin';
  ELSIF ex_id IS NOT NULL THEN
    DELETE FROM attendance_records WHERE id = ex_id;
  END IF;
END;
$$;

-- Re-check everyone (or one person) over a date range, never before the start date or after today.
CREATE OR REPLACE FUNCTION public.sync_checkin_leaves(p_from date, p_to date, p_user uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d date;
  u uuid;
  n integer := 0;
  v_from date := greatest(p_from, checkin_leaves_start());
  v_to date := least(p_to, (now() AT TIME ZONE 'Asia/Kolkata')::date);
BEGIN
  IF v_from > v_to THEN RETURN 0; END IF;
  FOR u IN
    SELECT user_id FROM profiles WHERE p_user IS NULL OR user_id = p_user
    UNION
    SELECT DISTINCT user_id FROM attendance_records WHERE source = 'checkin' AND record_date BETWEEN v_from AND v_to AND (p_user IS NULL OR user_id = p_user)
  LOOP
    d := v_from;
    WHILE d <= v_to LOOP
      PERFORM sync_checkin_leave(u, d);
      n := n + 1;
      d := d + 1;
    END LOOP;
  END LOOP;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_checkin_leave(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_checkin_leaves(date, date, uuid) FROM PUBLIC, anon, authenticated;

-- ---------- triggers ----------
CREATE OR REPLACE FUNCTION public.trg_checkin_leave_punch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.employee_id IS NOT NULL THEN
    PERFORM sync_checkin_leave(NEW.employee_id, NEW.punch_date);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.employee_id IS NOT NULL
     AND (TG_OP = 'DELETE' OR OLD.employee_id IS DISTINCT FROM NEW.employee_id OR OLD.punch_date IS DISTINCT FROM NEW.punch_date) THEN
    PERFORM sync_checkin_leave(OLD.employee_id, OLD.punch_date);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_punch ON public.biometric_attendance_logs;
CREATE TRIGGER checkin_leave_punch AFTER INSERT OR UPDATE OF employee_id, punch_date, punch_timestamp OR DELETE
  ON public.biometric_attendance_logs FOR EACH ROW EXECUTE FUNCTION public.trg_checkin_leave_punch();

CREATE OR REPLACE FUNCTION public.trg_checkin_leave_override() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN PERFORM sync_checkin_leave(NEW.user_id, NEW.punch_date); END IF;
  IF TG_OP = 'DELETE' THEN PERFORM sync_checkin_leave(OLD.user_id, OLD.punch_date); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_override ON public.checkin_overrides;
CREATE TRIGGER checkin_leave_override AFTER INSERT OR UPDATE OR DELETE
  ON public.checkin_overrides FOR EACH ROW EXECUTE FUNCTION public.trg_checkin_leave_override();

CREATE OR REPLACE FUNCTION public.trg_checkin_leave_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_from date;
BEGIN
  v_from := CASE TG_OP WHEN 'DELETE' THEN OLD.effective_from WHEN 'INSERT' THEN NEW.effective_from
            ELSE least(OLD.effective_from, NEW.effective_from) END;
  PERFORM sync_checkin_leaves(v_from, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_rules ON public.attendance_shift_settings;
CREATE TRIGGER checkin_leave_rules AFTER INSERT OR UPDATE OR DELETE
  ON public.attendance_shift_settings FOR EACH ROW EXECUTE FUNCTION public.trg_checkin_leave_rules();

CREATE OR REPLACE FUNCTION public.trg_checkin_leave_holiday() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN PERFORM sync_checkin_leaves(NEW.holiday_date, NEW.holiday_date); END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM sync_checkin_leaves(OLD.holiday_date, OLD.holiday_date); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_holiday ON public.holidays;
CREATE TRIGGER checkin_leave_holiday AFTER INSERT OR UPDATE OR DELETE
  ON public.holidays FOR EACH ROW EXECUTE FUNCTION public.trg_checkin_leave_holiday();

CREATE OR REPLACE FUNCTION public.trg_checkin_leave_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM sync_checkin_leaves(checkin_leaves_start(), (now() AT TIME ZONE 'Asia/Kolkata')::date, NEW.user_id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_profile ON public.profiles;
CREATE TRIGGER checkin_leave_profile AFTER UPDATE OF uses_biometric, employee_role, joining_date
  ON public.profiles FOR EACH ROW
  WHEN (OLD.uses_biometric IS DISTINCT FROM NEW.uses_biometric OR OLD.employee_role IS DISTINCT FROM NEW.employee_role OR OLD.joining_date IS DISTINCT FROM NEW.joining_date)
  EXECUTE FUNCTION public.trg_checkin_leave_profile();

-- ---------- nightly: mark yesterday's no-punch days ----------
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'checkin-leaves-nightly';
-- 00:20 India time (18:50 UTC): the day is over. Also re-checks the day before, in case the machine was late uploading.
SELECT cron.schedule('checkin-leaves-nightly', '50 18 * * *',
  $$SELECT public.sync_checkin_leaves(((now() AT TIME ZONE 'Asia/Kolkata')::date - 2), ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1))$$);
