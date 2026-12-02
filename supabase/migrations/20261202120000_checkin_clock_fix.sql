-- Fingerprint machine clock fix (owner's request, 2 Dec 2026).
-- The machine's clock runs behind India time (30 min since the evening of 23 Nov)
-- and cannot be changed on the device. Punches reach the website within seconds,
-- so while this fix is ON the check-in time is the moment the website received the
-- punch. If the machine was offline and sent the punch later, the receive time is
-- too late, so then the machine time + its known gap is used instead.
-- Raw punches are never changed: the machine's own time stays in
-- biometric_attendance_logs.punch_timestamp; this only changes what Check-ins shows.

CREATE TABLE IF NOT EXISTS public.checkin_clock_fix (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false,
  from_date date NOT NULL DEFAULT DATE '2026-11-24',
  machine_behind_minutes integer NOT NULL DEFAULT 30 CHECK (machine_behind_minutes BETWEEN -180 AND 180),
  updated_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checkin_clock_fix ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage clock fix" ON public.checkin_clock_fix;
CREATE POLICY "Admins manage clock fix" ON public.checkin_clock_fix
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Users view clock fix" ON public.checkin_clock_fix;
CREATE POLICY "Users view clock fix" ON public.checkin_clock_fix FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.checkin_clock_fix TO authenticated;
GRANT INSERT, UPDATE ON public.checkin_clock_fix TO authenticated;

DROP TRIGGER IF EXISTS update_checkin_clock_fix_updated_at ON public.checkin_clock_fix;
CREATE TRIGGER update_checkin_clock_fix_updated_at BEFORE UPDATE ON public.checkin_clock_fix
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS log_changes ON public.checkin_clock_fix;
CREATE TRIGGER log_changes AFTER INSERT OR UPDATE OR DELETE ON public.checkin_clock_fix
  FOR EACH ROW EXECUTE FUNCTION public.log_change();

INSERT INTO public.checkin_clock_fix (id, enabled, from_date, machine_behind_minutes)
VALUES (true, true, DATE '2026-11-24', 30)
ON CONFLICT (id) DO NOTHING;

-- The check-in time to use for one raw punch.
CREATE OR REPLACE FUNCTION public.checkin_effective_time(p_punch timestamptz, p_received timestamptz, p_date date)
RETURNS timestamptz
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN f.enabled IS TRUE AND p_date >= f.from_date THEN
      CASE
        -- Sent live (within 10 min of the gap): the website's receive time is the real time.
        WHEN p_received IS NOT NULL
             AND p_received - p_punch <= make_interval(mins => f.machine_behind_minutes + 10)
          THEN p_received
        -- Sent late (machine was offline): machine time + its gap.
        ELSE p_punch + make_interval(mins => f.machine_behind_minutes)
      END
    ELSE p_punch
  END
  FROM (SELECT true AS one) x
  LEFT JOIN public.checkin_clock_fix f ON f.id;
$$;
GRANT EXECUTE ON FUNCTION public.checkin_effective_time(timestamptz, timestamptz, date) TO authenticated;

-- daily_checkins: device_checkin is now the corrected time; machine_checkin keeps what the machine showed.
CREATE OR REPLACE VIEW public.daily_checkins WITH (security_invoker = true) AS
WITH firsts AS (
  SELECT employee_id AS user_id, punch_date,
         min(public.checkin_effective_time(punch_timestamp, received_at, punch_date)) AS device_checkin,
         min(punch_timestamp) AS machine_checkin
  FROM public.biometric_attendance_logs
  WHERE employee_id IS NOT NULL
  GROUP BY employee_id, punch_date
)
SELECT
  COALESCE(f.user_id, o.user_id) AS user_id,
  COALESCE(f.punch_date, o.punch_date) AS punch_date,
  f.device_checkin,
  CASE WHEN o.id IS NOT NULL THEN o.checkin_at ELSE f.device_checkin END AS checkin_at,
  (o.id IS NOT NULL) AS edited,
  o.note,
  o.status AS decided_status,
  f.machine_checkin
FROM firsts f
FULL JOIN public.checkin_overrides o ON o.user_id = f.user_id AND o.punch_date = f.punch_date;
GRANT SELECT ON public.daily_checkins TO authenticated;


-- Leaves sync uses the corrected time too.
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
$$;
REVOKE ALL ON FUNCTION public.sync_checkin_leave(uuid, date) FROM PUBLIC, anon, authenticated;

-- Turning the fix on/off or changing it re-checks Leaves from the affected date.
CREATE OR REPLACE FUNCTION public.trg_checkin_leave_clock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM sync_checkin_leaves(
    CASE TG_OP WHEN 'INSERT' THEN NEW.from_date ELSE least(OLD.from_date, NEW.from_date) END,
    (now() AT TIME ZONE 'Asia/Kolkata')::date);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS checkin_leave_clock ON public.checkin_clock_fix;
CREATE TRIGGER checkin_leave_clock AFTER INSERT OR UPDATE ON public.checkin_clock_fix
  FOR EACH ROW EXECUTE FUNCTION public.trg_checkin_leave_clock();
