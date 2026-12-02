import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/fetchAllRows";

/**
 * Daily check-ins from the biometric device: the first punch of each day
 * (later punches such as check-out are ignored), or an admin's correction.
 * Times are India time. Nothing here changes attendance records.
 */
export const IST = "Asia/Kolkata";

export interface CheckinDay {
  user_id: string;
  punch_date: string; // YYYY-MM-DD
  device_checkin: string | null;
  checkin_at: string | null;
  edited: boolean;
  note: string | null;
  /** Admin's decision for the day, if any. */
  decided_status: "ontime" | "late" | "half_day" | "absent" | null;
  /** What the machine's own clock showed (device_checkin is corrected when the clock fix is on). */
  machine_checkin?: string | null;
}

/**
 * Machine clock fix: the fingerprint machine's clock is behind India time and can't
 * be changed on the device. While on, check-in times are the moment the website
 * received the punch (or machine time + the gap if the machine sent it late).
 * Raw punches are never changed.
 */
export interface ClockFix {
  enabled: boolean;
  from_date: string; // YYYY-MM-DD
  machine_behind_minutes: number;
}

export async function loadClockFix(): Promise<ClockFix | null> {
  const { data, error } = await supabase
    .from("checkin_clock_fix" as never)
    .select("enabled, from_date, machine_behind_minutes")
    .maybeSingle();
  if (error) return null;
  return (data as ClockFix | null) ?? null;
}

export async function saveClockFix(fix: ClockFix) {
  const { error } = await supabase
    .from("checkin_clock_fix" as never)
    .upsert({ id: true, ...fix, updated_at: new Date().toISOString() } as never, { onConflict: "id" });
  if (error) throw error;
}

/** How far behind the machine clock is right now, from its recent live punches (minutes), or null. */
export async function measureClockGap(): Promise<{ minutes: number; punches: number } | null> {
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const { data } = await supabase
    .from("biometric_attendance_logs")
    .select("punch_timestamp, received_at")
    .gte("received_at", since)
    .order("received_at", { ascending: false })
    .limit(40);
  const lags = (data ?? [])
    .map((r: { punch_timestamp: string; received_at: string }) => (Date.parse(r.received_at) - Date.parse(r.punch_timestamp)) / 60000)
    .filter((m) => Number.isFinite(m) && Math.abs(m) <= 180)
    .sort((a, b) => a - b);
  if (lags.length < 3) return null;
  return { minutes: Math.round(lags[Math.floor(lags.length / 2)]), punches: lags.length };
}
export interface Shift {
  effective_from: string;
  shift_start: string; // HH:MM:SS
  grace_minutes: number;
  /** Later than this many minutes after the start → "Half day?" for review. */
  half_day_after_minutes: number;
  /** A first punch this many minutes after the start is really a check-out → "Missed check-in". */
  checkout_after_minutes: number;
  notes?: string | null;
}
export type DayStatus =
  | { kind: "ontime"; minutes: number; byAdmin?: boolean }
  | { kind: "late"; minutes: number | null; byAdmin?: boolean }
  | { kind: "half_day"; minutes: number | null; byAdmin?: boolean }
  | { kind: "absent"; byAdmin: true }
  /** Needs a decision: probably a half day (came very late). */
  | { kind: "half_day_review"; minutes: number }
  /** Needs a decision: only a late punch (probably a check-out), no check-in. */
  | { kind: "missed"; at: string }
  /** No punch, but a leave/absence is recorded in Leaves. */
  | { kind: "leave"; label: string }
  | { kind: "none" }
  | { kind: "weekend" }
  | { kind: "holiday"; name: string }
  | { kind: "future" };

export async function loadCheckins(from: string, to: string, userId?: string): Promise<CheckinDay[]> {
  return fetchAllRows<CheckinDay>((f, t) => {
    let q = supabase
      .from("daily_checkins" as never)
      .select("*")
      .gte("punch_date", from)
      .lte("punch_date", to);
    if (userId) q = q.eq("user_id", userId);
    return q.order("punch_date").order("user_id").range(f, t) as never;
  });
}

export async function loadShifts(): Promise<Shift[]> {
  const { data } = await supabase.from("attendance_shift_settings").select("effective_from, shift_start, grace_minutes, half_day_after_minutes, checkout_after_minutes, notes").order("effective_from");
  return (data ?? []) as Shift[];
}

export async function loadHolidays(from: string, to: string): Promise<Map<string, string>> {
  const { data } = await supabase.from("holidays").select("holiday_date, name").gte("holiday_date", from).lte("holiday_date", to);
  return new Map((data ?? []).map((h: { holiday_date: string; name: string }) => [h.holiday_date, h.name]));
}

/** HH:MM in India time. */
export const istTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit" }) : "—";
const istMinutes = (iso: string) => {
  const [h, m] = istTime(iso).split(":").map(Number);
  return h * 60 + m;
};

/** Shift in force on a date (latest setting effective on or before it). */
export const shiftFor = (date: string, shifts: Shift[]) =>
  [...shifts].reverse().find((s) => s.effective_from <= date) ?? null;

export const shiftLabel = (s: Shift | null) => (s ? s.shift_start.slice(0, 5) : null);

export const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: IST });

export const isWeekend = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 || d === 6;
};

/** Minutes after shift start (negative = early), or null without a shift. */
export function minutesLate(date: string, iso: string, shifts: Shift[]) {
  const shift = shiftFor(date, shifts);
  if (!shift) return null;
  const [h, m] = shift.shift_start.split(":").map(Number);
  return istMinutes(iso) - (h * 60 + m);
}

/**
 * One status per person per day. Precedence: admin decision → admin-corrected
 * or device first punch (on time / late / half day? / missed check-in) →
 * holiday → weekend → recorded leave → no punch.
 */
export function statusFor(
  date: string,
  day: CheckinDay | undefined,
  shifts: Shift[],
  holidays: Map<string, string>,
  leave?: string | null
): DayStatus {
  const late = day?.checkin_at ? minutesLate(date, day.checkin_at, shifts) : null;
  switch (day?.decided_status) {
    case "ontime":
      return { kind: "ontime", minutes: late ?? 0, byAdmin: true };
    case "late":
      return { kind: "late", minutes: late, byAdmin: true };
    case "half_day":
      return { kind: "half_day", minutes: late, byAdmin: true };
    case "absent":
      return { kind: "absent", byAdmin: true };
  }
  if (day?.checkin_at) {
    const shift = shiftFor(date, shifts);
    if (!shift || late === null) return { kind: "ontime", minutes: 0 };
    if (late <= (shift.grace_minutes || 0)) return { kind: "ontime", minutes: late };
    // A device punch long after the start is a check-out, not a check-in.
    if (!day.edited && late >= (shift.checkout_after_minutes ?? 240)) return { kind: "missed", at: day.checkin_at };
    if (late > (shift.half_day_after_minutes ?? 120)) return { kind: "half_day_review", minutes: late };
    return { kind: "late", minutes: late };
  }
  if (day?.edited) return { kind: "absent", byAdmin: true };
  if (holidays.has(date)) return { kind: "holiday", name: holidays.get(date)! };
  if (isWeekend(date)) return { kind: "weekend" };
  if (date > todayIST()) return { kind: "future" };
  if (leave) return { kind: "leave", label: leave };
  // Today, before the shift has started (plus grace), nobody is missing yet.
  if (date === todayIST()) {
    const shift = shiftFor(date, shifts);
    if (shift) {
      const [h, m] = shift.shift_start.split(":").map(Number);
      if (istMinutes(new Date().toISOString()) <= h * 60 + m + (shift.grace_minutes || 0)) return { kind: "future" };
    }
  }
  return { kind: "none" };
}

export const lateText = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
};

/** All dates (YYYY-MM-DD) in a month. */
export const monthDates = (year: number, month: number) =>
  Array.from({ length: new Date(year, month, 0).getDate() }, (_, i) => `${year}-${String(month).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`);

export type Decision = "ontime" | "late" | "half_day" | "absent";

/** Admin decision for a day: status, optional check-in time (HH:MM India time) and note. */
export async function saveCorrection(userId: string, date: string, time: string | null, note: string | null, status: Decision | null = null) {
  const checkin_at = time ? `${date}T${time.slice(0, 5)}:00+05:30` : null; // "16:05" or "16:05:00"
  const { error } = await supabase
    .from("checkin_overrides" as never)
    .upsert({ user_id: userId, punch_date: date, checkin_at, note: note?.trim() || null, status } as never, { onConflict: "user_id,punch_date" });
  if (error) throw new Error(error.message);
  // Leaves follows this decision automatically (database trigger sync_checkin_leave).
}

/** Remove an admin correction so the device's first punch is used again. */
export async function resetCorrection(userId: string, date: string) {
  const { error } = await supabase.from("checkin_overrides" as never).delete().eq("user_id", userId).eq("punch_date", date);
  if (error) throw new Error(error.message);
}

/** Leave/absence recorded in Leaves (attendance_records) per user and date. */
export async function loadLeaves(from: string, to: string, userId?: string): Promise<Map<string, string>> {
  // Entries that came from Check-ins decisions are already shown as those decisions.
  let q = supabase
    .from("attendance_records")
    .select("user_id, record_date, status")
    .gte("record_date", from)
    .lte("record_date", to)
    .neq("source", "checkin");
  if (userId) q = q.eq("user_id", userId);
  const { data } = await q;
  const label: Record<string, string> = { absent: "Leave / absent", half_day: "Half day (leave)", late: "Late (recorded)" };
  return new Map(
    (data ?? [])
      .filter((r: { status: string }) => r.status !== "late")
      .map((r: { user_id: string; record_date: string; status: string }) => [`${r.user_id}|${r.record_date}`, label[r.status] ?? r.status])
  );
}

/** Save shift rules effective from a date (replaces the rules for that date). */
export async function saveShift(s: { effective_from: string; shift_start: string; grace_minutes: number; half_day_after_minutes: number; checkout_after_minutes: number; notes: string | null }) {
  // Accept "16:00" or "16:00:00" from the time box.
  const shift_start = `${s.shift_start.slice(0, 5)}:00`;
  const { error } = await supabase
    .from("attendance_shift_settings")
    .upsert({ ...s, shift_start, updated_at: new Date().toISOString() } as never, { onConflict: "effective_from" });
  if (error) throw new Error(error.message);
}

/** Remove the shift rule that starts on this date. */
export async function deleteShift(effectiveFrom: string) {
  const { error } = await supabase.from("attendance_shift_settings").delete().eq("effective_from", effectiveFrom);
  if (error) throw new Error(error.message);
}

/** Turn fingerprint check-ins on or off for one person. */
export async function setUsesBiometric(userId: string, on: boolean) {
  const { error } = await supabase.from("profiles").update({ uses_biometric: on } as never).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

/** Statuses that need an admin decision. */
export const needsReview = (s: DayStatus) => s.kind === "missed" || s.kind === "half_day_review" || s.kind === "none";

// ---------- Correction requests (trader asks, admin decides) ----------
export interface CheckinRequest {
  id: string;
  user_id: string;
  punch_date: string;
  requested_time: string | null; // HH:MM:SS
  reason: string;
  status: "pending" | "approved" | "rejected";
  admin_note: string | null;
  decided_at: string | null;
  created_at: string;
}

export async function loadRequests(opts: { userId?: string; pendingOnly?: boolean; from?: string; to?: string } = {}): Promise<CheckinRequest[]> {
  let q = supabase.from("checkin_requests").select("*").order("created_at", { ascending: false }).limit(500);
  if (opts.userId) q = q.eq("user_id", opts.userId);
  if (opts.pendingOnly) q = q.eq("status", "pending");
  if (opts.from) q = q.gte("punch_date", opts.from);
  if (opts.to) q = q.lte("punch_date", opts.to);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as CheckinRequest[];
}

export async function fileRequest(date: string, time: string | null, reason: string) {
  const { error } = await supabase.from("checkin_requests").insert({ punch_date: date, requested_time: time ? `${time}:00` : null, reason: reason.trim() });
  if (error) throw new Error(/one_pending|duplicate/i.test(error.message) ? "You already have an open request for this day." : error.message);
}

export async function withdrawRequest(id: string) {
  const { error } = await supabase.from("checkin_requests").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/**
 * Approve: saves the requested time as that day's check-in (status follows the
 * shift rules, or the admin's chosen status). Reject: just records the answer.
 */
/**
 * Approve (with the trader's time, or `adminTime` — e.g. the time seen on CCTV)
 * or decline a request.
 */
export async function decideRequest(
  r: CheckinRequest,
  approve: boolean,
  adminNote: string | null,
  status: Decision | null = null,
  adminTime: string | null = null,
) {
  if (approve) {
    const time = adminTime ? adminTime.slice(0, 5) : r.requested_time ? r.requested_time.slice(0, 5) : null;
    const note = adminTime ? `Request: ${r.reason} · admin set ${time} (CCTV)` : `Request: ${r.reason}`;
    await saveCorrection(r.user_id, r.punch_date, time, note.slice(0, 500), status ?? (time ? null : "ontime"));
  }
  const { data: auth } = await supabase.auth.getUser();
  const { error } = await supabase
    .from("checkin_requests")
    .update({ status: approve ? "approved" : "rejected", admin_note: adminNote?.trim() || null, decided_by: auth.user?.id ?? null, decided_at: new Date().toISOString() })
    .eq("id", r.id);
  if (error) throw new Error(error.message);
}
