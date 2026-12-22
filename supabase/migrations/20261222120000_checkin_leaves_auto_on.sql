-- Owner's decision, 22 Dec 2026: the fingerprint machine now feeds Leaves from 1 Dec 2026.
--  * first punch after shift start + grace = Late (counts toward the payout sheet's 3-lates rule);
--  * no punch on a working day = Absent once the day is over;
--  * the admin's Check-ins decision still always wins; leaves entered by hand are never touched;
--  * nothing before 1 Dec 2026 is written by the machine (November stays as it is).
-- Unlinked PIN 1 is the owner and stays unlinked on purpose.

CREATE OR REPLACE FUNCTION public.checkin_leaves_start() RETURNS date
LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-12-01' $$;

CREATE OR REPLACE FUNCTION public.sync_checkin_leave(p_user uuid, p_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    IF checkin_leaves_auto_enabled() AND p_date >= checkin_leaves_start() AND v_found AND lower(coalesce(v_role, '')) IN ('trader', 'trainee') AND v_uses IS NOT FALSE THEN
      v_first := CASE WHEN o_id IS NOT NULL THEN o_checkin
                      ELSE (SELECT min(checkin_effective_time(punch_timestamp, received_at, punch_date)) FROM biometric_attendance_logs WHERE employee_id = p_user AND punch_date = p_date) END;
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
$function$
;

CREATE OR REPLACE FUNCTION public.checkin_leaves_auto_enabled() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT true $$;

-- Fill in 1 Dec to today.
SELECT public.sync_checkin_leaves(DATE '2026-12-01', (now() AT TIME ZONE 'Asia/Kolkata')::date);
