# Project Architecture Rules

- Biometric ADMS requests must preserve each idempotent raw punch for admin review; raw punches are never edited or removed.
- Leaves (attendance_records) follow Check-ins through the database function sync_checkin_leave (owner's decision, 30 Nov 2026): the admin's Check-ins decision always wins, leaves entered by hand are never touched, and machine-only results (late punch, no punch after the day ends) are written only while checkin_leaves_auto_enabled() returns true.
- ADMS request diagnostics are stored as bounded redacted metadata on admin-only event records; credentials and unredacted request bodies are never captured, so support can inspect traffic safely.