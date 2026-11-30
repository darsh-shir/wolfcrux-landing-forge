-- One-time: November's admin decisions on the Check-ins page (Absent / Half day / Late)
-- go into Leaves so they count in the leave balance. Hand-entered leaves are kept as they are.
INSERT INTO public.attendance_records (user_id, record_date, status, is_deductible, notes, source)
SELECT o.user_id, o.punch_date, o.status, o.status <> 'late', 'From Check-ins', 'checkin'
FROM public.checkin_overrides o
WHERE o.punch_date >= '2026-11-01' AND o.status IN ('absent', 'half_day', 'late')
ON CONFLICT (user_id, record_date) DO NOTHING;
